"""ServiceBackend tests (remote.target = service)."""

from __future__ import annotations

import http.server
import json
import threading

import pytest

from svg_core.config import Config
from svg_core.errors import ConversionError
from svg_core.service_client import ServiceBackend


class Handler(http.server.BaseHTTPRequestHandler):
    mode = "ok"

    def log_message(self, *args):
        pass

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        type(self).last = {"path": self.path, "headers": dict(self.headers), "body": body}
        if self.mode == "auth":
            if self.headers.get("Authorization") != "Bearer key":
                return self._reply(401, {"error": {"category": "input", "message": "bad key"}})
        if self.mode == "error":
            return self._reply(
                502, {"error": {"category": "backend-unavailable", "message": "no engine"}}
            )
        if "image_base64" not in body:
            return self._reply(400, {"error": {"category": "input", "message": "no image"}})
        self._reply(200, {"svg": "<svg xmlns='http://www.w3.org/2000/svg'/>"})

    def _reply(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


@pytest.fixture()
def server():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def make_config(url: str, key: str = "") -> Config:
    cfg = Config()
    cfg.backend = "remote"
    cfg.remote.target = "service"
    cfg.remote.base_url = url
    cfg.remote.api_key = key
    return cfg


def test_invoke_ok(server):
    Handler.mode = "ok"
    out = ServiceBackend(make_config(server)).invoke("image_to_svg", {"image_base64": "x"})
    assert out["svg"].startswith("<svg")
    assert Handler.last["path"] == "/v1/tools/image_to_svg"


def test_key_is_sent(server):
    Handler.mode = "auth"
    with pytest.raises(ConversionError) as err:
        ServiceBackend(make_config(server)).invoke("image_to_svg", {})
    assert "bad key" in err.value.message
    ServiceBackend(make_config(server, "key")).invoke("image_to_svg", {"image_base64": "x"})


def test_error_category_passes_through(server):
    Handler.mode = "error"
    with pytest.raises(ConversionError) as err:
        ServiceBackend(make_config(server)).invoke("image_to_svg", {})
    assert err.value.category == "backend-unavailable"


def test_unreachable():
    with pytest.raises(ConversionError) as err:
        ServiceBackend(make_config("http://127.0.0.1:1")).invoke("image_to_svg", {})
    assert err.value.category == "backend-unavailable"
    assert "127.0.0.1:1" in err.value.message


def test_registry_routes_model_mode_to_service(server):
    """backend=remote target=service: model calls are forwarded, not local."""
    from svg_core.tools import build_registry

    Handler.mode = "ok"
    cfg = make_config(server, "key")
    cfg.remote.api_key = "key"
    result = build_registry(cfg).call_tool(
        "image_to_svg",
        {
            "image_base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ"
            "AAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            "mode": "model",
        },
    )
    assert result["svg"].startswith("<svg")
    assert Handler.last["headers"].get("Authorization") == "Bearer key"
