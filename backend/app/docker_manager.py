import asyncio
import contextlib
import json
import logging
import os
import shlex
from pathlib import Path

import httpx

logger = logging.getLogger("sgfleet-admin")

SWITCH_DIR = os.environ.get("SWITCH_DIR", "/opt/switch")
# Host-side path to the models directory. Used as the bind source when spawning
# model containers via the docker daemon (which resolves paths on the host, not
# inside the admin container). Defaults to the documented path so setups that
# don't explicitly set this still produce correct binds.
MODELS_DIR = os.environ.get("HOST_MODELS_DIR") or os.environ.get("MODELS_DIR", "YOUR_MODELS_PATH/vllm_models")
CONTAINER_MODELS_DIR = "/models"
CONTAINER_MODELS_DIR_RW = "/downloads"
# Host-side path to model container logs (passed as env var, resolves correctly for docker run)
HOST_LOGS_DIR = os.environ.get("HOST_LOGS_DIR", "/logs")

ADMIN_SKIP = {
    "sgfleet-backend",
    "sgfleet-frontend",
    "sgfleet-admin",
    "sgfleet-alloy",
    "sgfleet-nginx-exporter",
}


class ModelError(Exception):
    pass


async def _run(cmd: list[str]) -> str:
    logger.info("Running: %s", " ".join(cmd))
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await proc.communicate()
    out = stdout.decode()
    err = stderr.decode()
    if proc.returncode != 0:
        raise ModelError(f"Command failed (rc={proc.returncode}): {err.strip()}")
    return out.strip()


async def _stop_container(container_name: str, grace_period: int = 10) -> None:
    try:
        await _run(["docker", "stop", "-t", str(grace_period), container_name])
    except ModelError:
        logger.warning("Container %s may already be stopped or not found", container_name)
    try:
        await _run(["docker", "rm", "-f", container_name])
    except ModelError:
        logger.warning("Container %s may already be removed", container_name)


async def _stop_all_stray_containers(known_names: set[str] | None = None) -> None:
    skip = ADMIN_SKIP | (known_names or set())
    try:
        out = await _run(
            [
                "docker",
                "ps",
                "--filter",
                "name=sgfleet-",
                "--format",
                "{{.Names}}",
            ]
        )
        containers = [c.strip() for c in out.splitlines() if c.strip()]
        to_stop = [c for c in containers if c not in skip]
        for c in to_stop:
            logger.info("Stopping stray container: %s", c)
            await _stop_container(c)
    except ModelError as e:
        logger.warning("Failed to list containers for cleanup: %s", e)


def build_docker_run_cmd(model: dict, is_primary: bool = False) -> list[str]:
    container_name = model["container_name"]
    container_alias = model["container_alias"]
    image = model["image"]
    model_path = model["model_path"]
    port = model["port"]
    gpu = model.get("gpu") or "auto"
    env = model.get("environment", {})
    command_flags = model.get("command_flags", [])

    cmd = [
        "docker",
        "run",
        "-d",
        "--name",
        container_name,
        "--network",
        "sgfleet_default",
        "--network-alias",
        container_alias,
    ]

    if is_primary:
        cmd.extend(["--network-alias", "sgfleet-server"])

    if gpu == "auto":
        cmd.extend(["--gpus", "all"])
    else:
        cmd.extend(["--gpus", f"device={gpu}"])

    coredumps_enabled = model.get("crash_diagnostics", False)

    cmd.extend(
        [
            "--shm-size",
            "32g",
            "--ipc",
            "host",
            "--cap-add",
            "SYS_NICE",
        ]
    )
    if coredumps_enabled:
        cmd.extend(["--cap-add", "SYS_PTRACE"])
    cmd.extend(
        [
            "--restart",
            "unless-stopped",
            "--log-driver",
            "json-file",
            "--log-opt",
            "max-size=10m",
            "--log-opt",
            "max-file=3",
        ]
    )

    extra_env = {}
    if coredumps_enabled:
        extra_env = {
            "CUDA_ENABLE_USER_TRIGGERED_COREDUMP": "1",
            "CUDA_COREDUMP_DIR": "/logs/coredumps",
        }
    for key, value in {**extra_env, **env}.items():
        cmd.extend(["-e", f"{key}={value}"])

    cmd.extend(["-v", f"{MODELS_DIR}:/models"])
    # Mount logs directory for persistent tee'd logs
    cmd.extend(["-v", f"{HOST_LOGS_DIR}:/logs"])

    # Wrap sglang serve with tee to persist logs to host volume
    # This ensures logs survive container removal (docker rm -f)
    log_path = f"/logs/{container_name}.log"
    # Build sglang args as a proper list to avoid shell injection
    sglang_args = [
        "sglang",
        "serve",
        "--model-path",
        shlex.quote(model_path),
        "--host",
        "0.0.0.0",
        "--port",
        str(port),
    ]
    if command_flags:
        sglang_args.extend(shlex.quote(f) for f in command_flags)
    # pipefail ensures the exit code is sglang's, not tee's, so Docker
    # restart policy triggers correctly when the model process crashes
    coredump_setup = "mkdir -p /logs/coredumps; " if coredumps_enabled else ""
    tee_cmd = f"set -o pipefail; {coredump_setup}exec {' '.join(sglang_args)} 2>&1 | tee -a '{log_path}'"

    cmd.append(image)
    # Use bash (not sh) because `set -o pipefail` is a bash builtin; the
    # container's /bin/sh is dash, which errors with "Illegal option -o pipefail".
    cmd.extend(["bash", "-c", tee_cmd])

    return cmd


DEFAULT_STARTUP_TIMEOUT = int(os.environ.get("MODEL_STARTUP_TIMEOUT", "600"))


async def start_model(model: dict, is_primary: bool = False) -> None:
    """Start a model container and wait until its /health endpoint is reachable.

    Raises ModelError if the container fails to start or the health check
    doesn't succeed within the timeout.
    """
    from .db import clear_startup_error, save_startup_error, set_pending_restart

    container_name = model["container_name"]
    model_id = model["model_id"]
    asyncio.create_task(_log_config_version(model))

    # Clear previous startup error on new attempt
    await clear_startup_error(model_id)

    try:
        status = await get_container_status(container_name)
        already_running = bool(status and status.get("state", "running") == "running")
    except ModelError:
        already_running = False

    if not already_running:
        cmd = build_docker_run_cmd(model, is_primary)
        primary_label = " (primary)" if is_primary else ""
        logger.info("Starting model %s%s", container_name, primary_label)
        try:
            await _run(cmd)
        except ModelError as e:
            error_msg = str(e)
            logger.error("Failed to start container %s: %s", container_name, error_msg)
            await save_startup_error(model_id, f"Container failed to start: {error_msg}")
            raise
    else:
        logger.info("Container %s already running, skipping docker run", container_name)
        # Ensure primary alias is assigned to already-running containers
        if is_primary:
            with contextlib.suppress(ModelError):
                await _run(["docker", "network", "disconnect", "-f", "sgfleet_default", container_name])
            try:
                await _run(
                    [
                        "docker",
                        "network",
                        "connect",
                        "--alias",
                        "sgfleet-server",
                        "--alias",
                        model["container_alias"],
                        "sgfleet_default",
                        container_name,
                    ]
                )
                logger.info("Assigned primary network alias to %s", container_name)
            except ModelError as e:
                logger.warning("Failed to assign primary alias to %s: %s", container_name, e)

    # Wait for the model server to become reachable
    timeout = int(model.get("startup_timeout") or DEFAULT_STARTUP_TIMEOUT)
    endpoint = f"http://{container_name}:{model['port']}"
    try:
        await _wait_for_endpoint(endpoint, timeout=timeout, label=container_name)
    except ModelError as e:
        error_msg = str(e)
        logger.error("Model %s health check failed: %s", container_name, error_msg)
        await save_startup_error(model_id, f"Health check failed: {error_msg}")
        raise

    # A freshly created container runs the config currently stored in the DB,
    # so any pending-restart request has now been applied.
    if not already_running:
        try:
            await set_pending_restart(model_id, False)
        except Exception as e:  # noqa: BLE001
            logger.warning("Failed to clear pending_restart for %s: %s", model_id, e)


async def _log_config_version(model: dict):
    """Log the current config version for a model."""
    try:
        from .db import get_model_versions

        versions = await get_model_versions(model["model_id"])
        if versions:
            latest = versions[0]
            logger.info(
                "Starting %s with config version %d (saved %s)",
                model["model_id"],
                latest["version"],
                latest["created_at"],
            )
        else:
            logger.info("Starting %s (no config version history)", model["model_id"])
    except Exception:
        logger.info("Starting %s", model["model_id"])


async def _wait_for_endpoint(endpoint: str, timeout: int, label: str = "") -> None:
    """Poll {endpoint}/health until success or timeout.

    Raises ModelError when the deadline is exceeded without a successful response.
    """
    import time

    start = time.monotonic()
    deadline = start + timeout
    interval = 2.0
    last_error: str | None = None
    while time.monotonic() < deadline:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(f"{endpoint}/health")
                if resp.status_code < 500:
                    elapsed = time.monotonic() - start
                    logger.info(
                        "Model %s reachable at %s after %.1fs",
                        label,
                        endpoint,
                        elapsed,
                    )
                    return
                last_error = f"HTTP {resp.status_code}"
        except Exception as e:  # noqa: BLE001
            last_error = f"{type(e).__name__}: {e}"
        await asyncio.sleep(interval)
        interval = min(interval * 1.5, 10.0)
    raise ModelError(
        f"Model {label} did not become reachable within {timeout}s at "
        f"{endpoint} (last error: {last_error or 'no response'})"
    )


async def stop_model(model: dict, grace_period: int | None = None) -> None:
    container_name = model["container_name"]
    gp = grace_period if grace_period is not None else model.get("grace_period", 10)
    logger.info("Stopping model container: %s", container_name)
    await _stop_container(container_name, gp)


async def restart_model(model: dict, is_primary: bool = False) -> None:
    """Force-recreate a model container so stored config changes take effect.

    ``start_model`` deliberately skips ``docker run`` when the container is
    already running, which means it can never apply new run flags, image, env
    vars or port. Docker only reads those at container creation, so a restart
    must remove the old container first.
    """
    container_name = model["container_name"]
    logger.info("Restarting model container: %s", container_name)
    await stop_model(model)
    await start_model(model, is_primary)


async def ensure_models_sync(all_models: list[dict], mark_ready_fn=None, mark_not_ready_fn=None) -> set[str]:
    """Reconcile running containers with configured models.

    Returns the set of model_ids whose containers are up AND passed the health
    check. If mark_ready_fn/mark_not_ready_fn are provided, they are called
    incrementally as each model passes/fails its health check, allowing the
    gateway to route to models as soon as they are ready rather than waiting
    for all models to complete.
    """
    Path(SWITCH_DIR).mkdir(parents=True, exist_ok=True)

    active_models = [m for m in all_models if m.get("active")]
    inactive_models = [m for m in all_models if not m.get("active")]

    known_names = {m["container_name"] for m in all_models}

    for m in inactive_models:
        await stop_model(m)
        if mark_not_ready_fn:
            mark_not_ready_fn(m["model_id"])

    await _stop_all_stray_containers(known_names)

    primary_model = active_models[0] if active_models else None

    ready_ids: set[str] = set()
    failures: dict[str, str] = {}

    for m in active_models:
        is_primary = m is primary_model
        try:
            await start_model(m, is_primary)
            ready_ids.add(m["model_id"])
            if mark_ready_fn:
                mark_ready_fn(m["model_id"])
        except ModelError as e:
            failures[m["model_id"]] = str(e)
            logger.error("Model %s failed to become ready: %s", m["model_id"], e)
            if mark_not_ready_fn:
                mark_not_ready_fn(m["model_id"])

    if primary_model:
        _write_status(
            {
                "profile": primary_model["model_id"],
                "state": "active" if primary_model["model_id"] in ready_ids else "starting",
                "models": [
                    {
                        "id": m["model_id"],
                        "name": m["name"],
                        "container_name": m["container_name"],
                        "port": m["port"],
                        "is_primary": m is primary_model,
                        "ready": m["model_id"] in ready_ids,
                        "error": failures.get(m["model_id"]),
                    }
                    for m in active_models
                ],
            }
        )
        logger.info(
            "Models synced. Primary: %s. Ready: %s. Failed: %s",
            primary_model["model_id"],
            sorted(ready_ids),
            sorted(failures),
        )
    else:
        _write_status({"profile": None, "state": "inactive", "models": []})
        logger.info("No active models configured")

    return ready_ids


async def get_container_status(container_name: str) -> dict | None:
    try:
        out = await _run(
            [
                "docker",
                "inspect",
                "--format",
                "{{if .State.Running}}running{{else}}stopped{{end}}",
                container_name,
            ]
        )
        return {
            "container_name": container_name,
            "state": out,
        }
    except ModelError:
        return None


async def get_container_logs(container_name: str, tail: int = 100) -> str:
    try:
        return await _run(["docker", "logs", "--tail", str(tail), container_name])
    except ModelError as e:
        logger.warning("Failed to get logs for %s: %s", container_name, e)
        return ""


async def stream_container_logs(container_name: str, tail: int = 500):
    """Async generator that streams docker container logs line by line.

    Uses `docker logs --timestamps -f --tail N` for real-time streaming.
    Yields raw log lines as they arrive from stdout.
    Raises ModelError if the container is not found.
    """
    cmd = [
        "docker",
        "logs",
        "--timestamps",
        "-f",
        "--tail",
        str(tail),
        container_name,
    ]
    logger.info("Streaming logs: %s", " ".join(cmd))
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    # Check stderr for "No such container" errors early
    stderr_task = None
    stderr_lines = []

    async def read_stderr():
        if proc.stderr:
            async for line in proc.stderr:
                stderr_lines.append(line.decode(errors="replace"))

    stderr_task = asyncio.create_task(read_stderr())

    try:
        buffer = ""
        if proc.stdout:
            async for chunk in proc.stdout:
                buffer += chunk.decode(errors="replace")
                while "\n" in buffer:
                    line, buffer = buffer.split("\n", 1)
                    yield line
        if buffer.strip():
            yield buffer.strip()
    finally:
        if stderr_task:
            stderr_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await stderr_task
        proc.terminate()
        await proc.wait()

        # Check if container was not found
        stderr_text = "".join(stderr_lines)
        if "No such container" in stderr_text or "not found" in stderr_text.lower():
            raise ModelError(f"Container '{container_name}' not found")


async def read_persisted_logs(container_name: str, tail: int = 500):
    """Read logs from the persisted log file on the host volume.

    Returns an async generator that yields log lines.
    Returns nothing if the log file doesn't exist.
    """
    log_file = f"/logs/{container_name}.log"
    try:
        proc = await asyncio.create_subprocess_exec(
            "tail",
            "-n",
            str(tail),
            log_file,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _ = await proc.communicate()
        if proc.returncode != 0:
            # File doesn't exist or can't be read
            return

        buffer = stdout.decode(errors="replace")
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            if line:
                yield line
        if buffer.strip():
            yield buffer.strip()
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Failed to read persisted logs for %s", container_name)


async def run_logrotate() -> None:
    """Rotate model container logs using logrotate.

    Runs logrotate on the sgmfleet.conf config file to rotate any oversized
    log files. Non-critical — errors are logged but not raised.
    """
    try:
        proc = await asyncio.create_subprocess_exec(
            "logrotate",
            "-s",
            "/tmp/logrotate.state",
            "/etc/logrotate.d/sgfleet.conf",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await proc.communicate()
        if proc.returncode != 0:
            err = stderr.decode(errors="replace").strip()
            logger.warning("logrotate failed: %s", err)
        else:
            logger.info("logrotate completed successfully")
    except FileNotFoundError:
        logger.warning("logrotate not found, skipping log rotation")
    except OSError as e:
        logger.warning("Failed to run logrotate: %s", e)


def _write_status(data: dict) -> None:
    status_file = Path(SWITCH_DIR) / "active_profile.json"
    status_file.write_text(json.dumps(data, indent=2))
