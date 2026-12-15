"""HTTP server behavior tests (tasks 8.1-8.4)."""

from __future__ import annotations

import base64
import io
import threading
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from svg_core.config import Config
from svg_http_server.__main__ import create_app, validate_bind


def png_b64() -> str:
    img = Image.new("RGB", (32, 32), (255, 255, 255))
    ImageDraw.Draw(img).ellipse((4, 4, 28, 28), fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


@pytest.fixture()
def client():
    cfg = Config()
    with TestClient(create_app(cfg)) as c:  # context: lifespan + single event loop
        yield c


# -- 8.1 list + invoke + 404 --------------------------------------------------


def test_health_is_open(client):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["trace_engine"]["available"] is True
    assert body["model_engine"]["backend"] == "local"


def test_trace_invoke(client):
    r = client.post("/v1/tools/image_to_svg", json={"image_base64": png_b64(), "mode": "trace"})
    assert r.status_code == 200
    svg = r.json()["svg"]
    assert "<svg" in svg
    from xml.etree import ElementTree

    ElementTree.fromstring(svg[svg.index("<svg"):])  # the SVG document parses
    assert r.json()["contentType"] == "image/svg+xml"


def test_unknown_tool_404_lists_valid(client):
    r = client.post("/v1/tools/nope", json={"image_base64": png_b64()})
    assert r.status_code == 404
    assert "image_to_svg" in r.json()["error"]["message"]


def test_list_tools_requires_key_then_works():
    cfg = Config()
    cfg.server.api_key = "k"
    with TestClient(create_app(cfg)) as c:
      assert c.get("/v1/tools").status_code == 401
    assert c.get("/v1/tools", headers={"Authorization": "Bearer k"}).status_code == 200


# -- 8.2 auth ------------------------------------------------------------------


def test_missing_key_401_no_work_done():
    cfg = Config()
    cfg.server.api_key = "topsecret"
    c = TestClient(create_app(cfg))
    r = c.post("/v1/tools/image_to_svg", json={"image_base64": png_b64(), "mode": "trace"})
    assert r.status_code == 401
    r = c.post(
        "/v1/tools/image_to_svg",
        json={"image_base64": png_b64(), "mode": "trace"},
        headers={"Authorization": "Bearer wrong"},
    )
    assert r.status_code == 401
    r = c.post(
        "/v1/tools/image_to_svg",
        json={"image_base64": png_b64(), "mode": "trace"},
        headers={"Authorization": "Bearer topsecret"},
    )
    assert r.status_code == 200


def test_health_open_even_with_key():
    cfg = Config()
    cfg.server.api_key = "k"
    with TestClient(create_app(cfg)) as c:
        assert c.get("/health").status_code == 200


def test_insecure_bind_refused():
    cfg = Config()
    cfg.server.host = "0.0.0.0"
    with pytest.raises(SystemExit, match="without an API key"):
        validate_bind(cfg)
    cfg.server.api_key = "k"
    validate_bind(cfg)  # now fine
    cfg.server.host = "127.0.0.1"
    cfg.server.api_key = ""
    validate_bind(cfg)  # loopback without key is fine


# -- 8.4 error mapping + queue --------------------------------------------------


def test_undecodable_image_4xx(client):
    r = client.post(
        "/v1/tools/image_to_svg",
        json={"image_base64": base64.b64encode(b"junk").decode(), "mode": "trace"},
    )
    assert 400 <= r.status_code < 500
    assert r.json()["error"]["category"] == "input"


def test_model_without_backend_5xx(client):
    r = client.post("/v1/tools/image_to_svg", json={"image_base64": png_b64(), "mode": "model"})
    assert 500 <= r.status_code < 600
    assert r.json()["error"]["category"] == "backend-unavailable"


class SlowModelRegistry:
    """Stand-in registry: model calls take 0.3s, trace calls are fast."""

    def __init__(self):
        self.model_started = threading.Event()

    def list_tools(self):
        return [{"name": "image_to_svg", "description": "", "inputSchema": {}}]

    def call_tool(self, name, arguments):
        if arguments.get("mode") == "model":
            self.model_started.set()
            time.sleep(0.3)
            return {"svg": "<svg xmlns='x'/>"}
        return {"svg": "<svg xmlns='x'/>"}


def _post(c, payload):
    return c.post("/v1/tools/image_to_svg", json=payload)


def test_concurrent_model_requests_both_complete():
    cfg = Config()
    registry = SlowModelRegistry()
    with TestClient(create_app(cfg, registry=registry)) as c:
        _test_two_model_requests(c, png_b64)

def _test_two_model_requests(c, _):
    results = []

    def call():
        results.append(_post(c, {"image_base64": png_b64(), "mode": "model"}))

    threads = [threading.Thread(target=call) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert len(results) == 2, results
    assert all(r.status_code == 200 for r in results)


def test_queue_saturation_returns_503():
    cfg = Config()
    cfg.server.queue_depth = 1
    registry = SlowModelRegistry()
    app = create_app(cfg, registry=registry)
    with TestClient(app) as c:
        _test_saturation(c)

def _test_saturation(c):
    errors = []

    def call():
        try:
            r = _post(c, {"image_base64": png_b64(), "mode": "model"})
            errors.append(r.status_code)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=call) for _ in range(3)]
    for t in threads:
        t.start()
    time.sleep(0.05)
    for t in threads:
        t.join(timeout=15)
    assert not any(isinstance(e, Exception) for e in errors), errors
    # depth 1 + 1 in flight: the surplus request must be rejected, not queued
    assert 503 in errors, f"expected a 503 under saturation, got {errors}"


def test_trace_bypasses_model_load():
    cfg = Config()
    cfg.server.queue_depth = 1
    registry = SlowModelRegistry()
    with TestClient(create_app(cfg, registry=registry)) as c:
        _test_trace_bypass(c, registry)


def _test_trace_bypass(c, registry):
    def model():
        _post(c, {"image_base64": png_b64(), "mode": "model"})

    t = threading.Thread(target=model)
    t.start()
    registry.model_started.wait(5)
    start = time.monotonic()
    r = _post(c, {"image_base64": png_b64(), "mode": "trace"})
    elapsed = time.monotonic() - start
    t.join(timeout=10)
    assert r.status_code == 200
    assert elapsed < 0.25, f"trace waited {elapsed:.2f}s behind model work"


def test_cli_config_path_honored_via_sys_argv(monkeypatch, tmp_path):
    """Regression: console-script main() ignored the config path argument."""
    import pytest

    from svg_http_server.__main__ import main

    cfg = tmp_path / "srv.toml"
    cfg.write_text('[server]\nhost = "0.0.0.0"\n')  # non-loopback, no key -> refused
    monkeypatch.setattr("sys.argv", ["svg-http-server", str(cfg)])
    with pytest.raises(SystemExit, match="without an API key"):
        main()  # no argv passed: must fall through to sys.argv[1:]
