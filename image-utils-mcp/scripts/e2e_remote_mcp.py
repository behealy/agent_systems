"""Task 9.2: end-to-end MCP(remote) -> svg-http-server -> valid SVG.

Runs the real http-server as a subprocess with the mlx engine and an API
key, calls through the MCP server surface in remote/service mode, then
kills the server and asserts the agent-visible failure is
`backend-unavailable`.

usage: .venv/bin/python scripts/e2e_remote_mcp.py
"""

from __future__ import annotations

import asyncio
import base64
import io
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from xml.etree import ElementTree

from mcp.server.mcpserver.exceptions import UnexpectedToolError
from PIL import Image, ImageDraw

from svg_core.config import Config
from svg_core.tools import ToolRegistry
from svg_mcp_server.__main__ import build_server


def unwrap(exc: Exception) -> Exception:
    """MCP wraps tool exceptions; the core error is the ToolError cause."""
    seen = 0
    while isinstance(exc, UnexpectedToolError) and exc.__cause__ is not None and seen < 5:
        exc = exc.__cause__
        seen += 1
    return exc

PORT = 18321
KEY = "e2e-key-92"


def diagram_b64() -> str:
    img = Image.new("RGB", (256, 256), "white")
    d = ImageDraw.Draw(img)
    d.ellipse((48, 48, 208, 208), fill=(220, 40, 40), outline=(0, 0, 0), width=4)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def wait_health(timeout_s: float = 90.0) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=2) as r:
                if r.status == 200:
                    return True
        except (urllib.error.URLError, OSError):
            time.sleep(0.5)
    return False


def remote_config() -> Config:
    cfg = Config()
    cfg.backend = "remote"
    cfg.remote.target = "service"
    cfg.remote.base_url = f"http://127.0.0.1:{PORT}"
    cfg.remote.api_key = KEY
    cfg.engine.timeout_s = 900
    return cfg


def call_mcp(server, b64: str):
    return asyncio.run(
        server.call_tool("image_to_svg", {"mode": "model", "image_base64": b64})
    )


def main() -> int:
    env = {
        **os.environ,
        "SVG_MCP_ENGINE_KIND": "mlx",
        "SVG_MCP_SERVER_API_KEY": KEY,
        "SVG_MCP_SERVER_PORT": str(PORT),
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "svg_http_server"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        assert wait_health(), "http-server did not become healthy"
        print("health: ok (unauthenticated)")

        server = build_server(ToolRegistry(config=remote_config()))
        t0 = time.time()
        result = call_mcp(server, diagram_b64())
        text = "".join(c.text for c in result.content if getattr(c, "text", None))
        ElementTree.fromstring(text[text.index("<svg") :])
        print(f"RESULT|remote model call via MCP -> valid SVG in {time.time() - t0:.1f}s")

        # wrong key must be visible as an error too
        bad = remote_config()
        bad.remote.api_key = "wrong"
        bad_server = build_server(ToolRegistry(config=bad))
        try:
            call_mcp(bad_server, diagram_b64())
            print("FAIL: wrong key was accepted")
            return 1
        except Exception as exc:  # noqa: BLE001
            cause = unwrap(exc)
            assert "API key" in str(cause) or "401" in str(cause), str(cause)
            print("RESULT|wrong api key surfaces as error")

        # kill the server: MCP tool error must say backend-unavailable
        proc.send_signal(signal.SIGKILL)
        proc.wait(timeout=10)
        time.sleep(0.5)
        try:
            call_mcp(server, diagram_b64())
            print("FAIL: call succeeded with server dead")
            return 1
        except Exception as exc:  # noqa: BLE001
            cause = unwrap(exc)
            assert "backend-unavailable" in str(cause), str(cause)
            print(f"RESULT|killed server -> {cause}")
        print("OK: remote MCP -> http-server -> SVG; failures surface correctly")
        return 0
    finally:
        if proc.poll() is None:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
