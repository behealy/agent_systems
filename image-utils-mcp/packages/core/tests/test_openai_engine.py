"""OpenAIEngine tests against a local mock OpenAI-compatible server (6.1)."""

from __future__ import annotations

import http.server
import json
import threading
from xml.etree import ElementTree

import pytest
from PIL import Image

from svg_core.config import Config
from svg_core.engines import GenerationParams
from svg_core.engines_openai import OpenAIEngine
from svg_core.errors import ConversionError

VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>'


class MockHandler(http.server.BaseHTTPRequestHandler):
    mode = "ok"

    def log_message(self, *args):
        pass

    def _reply(self, code: int, body: dict | str) -> None:
        raw = body if isinstance(body, str) else json.dumps(body)
        raw = raw.encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        type(self).last_request = {"path": self.path, "body": body, "headers": dict(self.headers)}
        if self.mode == "auth":
            if self.headers.get("Authorization") != "Bearer s3cret":
                return self._reply(401, {"error": {"message": "bad key"}})
        if self.mode == "http500":
            return self._reply(500, {"error": {"message": "gpu on fire"}})
        content = f"here: {VALID_SVG}" if self.mode in ("ok", "auth") else "<svg><oops"
        return self._reply(
            200,
            {
                "id": "1",
                "object": "chat.completion",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": content}}],
            },
        )


@pytest.fixture()
def mock_server():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/v1"
    server.shutdown()


def params(timeout_s: float = 30.0) -> GenerationParams:
    return GenerationParams(
        prompt="<image> SVG:", max_tokens=30000, temperature=0.0, timeout_s=timeout_s
    )


def make_config(base_url: str, **extra) -> Config:
    cfg = Config()
    cfg.backend = "remote"
    cfg.remote.target = "openai"
    cfg.remote.base_url = base_url
    cfg.engine.kind = "openai"
    cfg.engine.extra = extra
    return cfg


def test_success_returns_content_and_sends_image(mock_server):
    MockHandler.mode = "ok"
    engine = OpenAIEngine(make_config(mock_server))
    raw = engine.generate(Image.new("RGB", (8, 8)), params())
    assert VALID_SVG in raw
    req = MockHandler.last_request
    assert req["path"] == "/v1/chat/completions"
    content = req["body"]["messages"][0]["content"]
    assert content[0]["image_url"]["url"].startswith("data:image/png;base64,")
    assert content[1]["text"] == "<image> SVG:"
    assert req["body"]["max_tokens"] == 30000


def test_omit_image_token_flag(mock_server):
    MockHandler.mode = "ok"
    engine = OpenAIEngine(make_config(mock_server, omit_image_token=True))
    engine.generate(Image.new("RGB", (8, 8)), params())
    assert MockHandler.last_request["body"]["messages"][0]["content"][1]["text"] == " SVG:"


def test_api_key_sent(mock_server):
    MockHandler.mode = "auth"
    cfg = make_config(mock_server)
    cfg.remote.api_key = "s3cret"
    engine = OpenAIEngine(cfg)
    raw = engine.generate(Image.new("RGB", (8, 8)), params())
    assert VALID_SVG in raw
    bad = OpenAIEngine(make_config(mock_server, api_key="wrong"))
    with pytest.raises(ConversionError) as err:
        bad.generate(Image.new("RGB", (8, 8)), params())
    assert err.value.category == "backend-unavailable"
    assert "401" in err.value.message


def test_http_500_maps_to_internal(mock_server):
    MockHandler.mode = "http500"
    engine = OpenAIEngine(make_config(mock_server))
    with pytest.raises(ConversionError) as err:
        engine.generate(Image.new("RGB", (8, 8)), params())
    assert err.value.category == "internal"
    assert "gpu on fire" in err.value.message


def test_unreachable_is_backend_unavailable():
    engine = OpenAIEngine(make_config("http://127.0.0.1:1/v1"))
    with pytest.raises(ConversionError) as err:
        engine.generate(Image.new("RGB", (8, 8)), params(timeout_s=2))
    assert err.value.category == "backend-unavailable"
    assert "127.0.0.1:1" in err.value.message


def test_missing_base_url_fails_fast():
    cfg = Config()
    cfg.engine.kind = "openai"
    with pytest.raises(ConversionError) as err:
        OpenAIEngine(cfg)
    assert err.value.category == "backend-unavailable"
    assert "remote.base_url" in err.value.message


def test_end_to_end_through_registry(monkeypatch, mock_server):
    """remote backend -> openai engine -> extract_svg -> valid SVG."""
    from svg_core.tools import build_registry

    MockHandler.mode = "ok"
    cfg = make_config(mock_server)
    result = build_registry(cfg).call_tool(
        "image_to_svg",
        {
            "image_base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ"
            "AAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            "mode": "model",
        },
    )
    ElementTree.fromstring(result["svg"])
