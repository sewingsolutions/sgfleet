"""Regression tests for POST /api/models/{model_id}/start.

The start endpoint must pass ``is_primary`` the same way
``ensure_models_sync`` does (first active model in id order). Otherwise a
Stop -> Start cycle via the admin UI leaves the primary container without
the ``sgfleet-server`` network alias, and the metrics pipeline (Alloy
scrape -> Prometheus -> SGLang Dashboard) goes dark.
"""

import asyncio
import os
from unittest.mock import AsyncMock, patch

os.environ.setdefault("ADMIN_API_KEY", "test-secret-key-for-testing")

import pytest
from fastapi.testclient import TestClient

ADMIN_KEY = "admin-test-key-123"


def _model_kwargs(model_id: str, active: bool) -> dict:
    return {
        "model_id": model_id,
        "name": f"Test {model_id}",
        "image": "lmsysorg/sglang:v0.5.16",
        "model_path": f"/models/{model_id}",
        "context_length": 8192,
        "max_output_length": 1024,
        "port": 30000,
        "container_name": f"sgfleet-{model_id}",
        "container_alias": f"sgfleet-{model_id}",
        "active": active,
    }


def _run(coro):
    """Run an app coroutine to completion in a fresh loop (sync test context)."""
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def create_models(specs: list[tuple[str, bool]]) -> None:
    """Insert models as (model_id, active) pairs, in the given id order."""
    from app.db import create_model

    for model_id, active in specs:
        _run(create_model(_model_kwargs(model_id, active)))


@pytest.fixture
async def client(db_path, _init_schema, monkeypatch):
    """TestClient with setup complete and an admin key in the per-test DB.

    Depends on db_path/_init_schema so the temp DB is in place before we seed
    it (autouse ordering alone is not guaranteed for async fixtures).
    """
    from app.config import settings
    from app.db import get_db, hash_key
    from app.main import app

    # The lifespan overwrites settings.admin_api_key from the DB (empty when
    # no encrypted key is stored) — pin it so we don't leak into later tests.
    monkeypatch.setattr(settings, "admin_api_key", os.environ["ADMIN_API_KEY"])

    async with get_db() as db:
        # setup_complete in the DB (not just the is_setup_complete patch) stops
        # the startup self-heal from overwriting the stored hash with the
        # ADMIN_API_KEY env var value.
        await db.execute("INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)", ("setup_complete", "true"))
        await db.execute(
            "INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)",
            ("admin_api_key_hash", hash_key(ADMIN_KEY)),
        )
        await db.commit()

    with patch("app.main.ensure_models_sync", AsyncMock(return_value=set())), TestClient(app) as c:
        yield c


def start_model(client, model_id: str) -> AsyncMock:
    with patch("app.admin_api.docker_start_model", new_callable=AsyncMock, return_value=None) as mock_start:
        resp = client.post(f"/api/models/{model_id}/start", headers={"Authorization": f"Bearer {ADMIN_KEY}"})
    assert resp.status_code == 200, resp.text
    return mock_start


class TestStartPrimarySelection:
    def test_sole_active_model_is_primary(self, client):
        # Inactive model inserted first: it must not win primary by id order.
        create_models([("model-b", False), ("model-a", True)])

        mock_start = start_model(client, "model-a")
        args = mock_start.await_args.args
        assert args[0]["model_id"] == "model-a"
        assert args[1] is True

    def test_start_first_active_of_two_is_primary(self, client):
        create_models([("model-a", True), ("model-b", True)])

        mock_start = start_model(client, "model-a")
        args = mock_start.await_args.args
        assert args[0]["model_id"] == "model-a"
        assert args[1] is True

    def test_start_second_active_of_two_is_not_primary(self, client):
        create_models([("model-a", True), ("model-b", True)])

        mock_start = start_model(client, "model-b")
        args = mock_start.await_args.args
        assert args[0]["model_id"] == "model-b"
        assert args[1] is False

    def test_start_inactive_model_is_not_primary(self, client):
        """No active models in the DB -> no primary (mirrors ensure_models_sync)."""
        create_models([("model-a", False)])

        mock_start = start_model(client, "model-a")
        args = mock_start.await_args.args
        assert args[0]["model_id"] == "model-a"
        assert args[1] is False

    def test_start_unknown_model_404(self, client):
        resp = client.post("/api/models/nope/start", headers={"Authorization": f"Bearer {ADMIN_KEY}"})
        assert resp.status_code == 404
