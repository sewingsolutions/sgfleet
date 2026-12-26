"""Models that come up after the startup timeout must become routable."""

import os
from unittest.mock import AsyncMock, patch

os.environ.setdefault("ADMIN_API_KEY", "test-secret-key-for-testing")

import httpx
import pytest
from app import main, model_registry
from fastapi.testclient import TestClient

MODEL = {"model_id": "model-a", "active": 1, "container_alias": "sgfleet-model-a", "port": 30000}


@pytest.fixture
def registry(monkeypatch):
    model_registry.set_ready_ids(set())
    monkeypatch.setattr(model_registry, "_models_cache", {"model-a": dict(MODEL)})
    clear = AsyncMock()
    monkeypatch.setattr(main, "clear_startup_error", clear)
    yield clear
    model_registry.set_ready_ids(set())


def _answer(**kwargs):
    return patch.object(httpx.AsyncClient, "get", AsyncMock(**kwargs))


async def test_late_model_becomes_ready(registry):
    with _answer(return_value=httpx.Response(200)):
        await main._recheck_unready_models()
    assert model_registry.is_ready("model-a")
    registry.assert_awaited_once_with("model-a")


@pytest.mark.parametrize(
    "result",
    [{"return_value": httpx.Response(503)}, {"side_effect": httpx.ConnectError("refused")}],
)
async def test_unhealthy_model_stays_unready(registry, result):
    with _answer(**result):
        await main._recheck_unready_models()
    assert not model_registry.is_ready("model-a")
    registry.assert_not_awaited()


async def test_inactive_model_is_not_probed(registry):
    model_registry._models_cache["model-a"]["active"] = 0
    with _answer(return_value=httpx.Response(200)) as get:
        await main._recheck_unready_models()
    get.assert_not_awaited()
    assert not model_registry.is_ready("model-a")


def test_health_answers_503_without_ready_model(registry):
    with patch("app.db.is_setup_complete", AsyncMock(return_value=True)):
        resp = TestClient(main.app).get("/health")
    assert resp.status_code == 503
