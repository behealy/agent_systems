"""Task 7.3 verification: run the README's remote MCP config snippet for real.

Starts svg-http-server (mlx engine, API key), spawns the `image-utils-mcp` console
command with the exact remote TOML from README.md via a stdio MCP client,
and performs a model-mode tool call.

usage: .venv/bin/python scripts/verify_readme_snippets.py
"""

from __future__ import annotations

import asyncio
import base64
import io
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from xml.etree import ElementTree

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from PIL import Image, ImageDraw

PORT = 18322
KEY = "readme-verify-key"
REPO = Path(__file__).resolve().parent.parent


def diagram_b64() -> str:
    img = Image.new("RGB", (256, 256), "white")
    ImageDraw.Draw(img).ellipse((48, 48, 208, 208), fill=(0, 90, 200), outline=(0, 0, 0), width=4)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def main() -> int:
    toml = f"""backend = "remote"
[remote]
target   = "service"
base_url = "http://127.0.0.1:{PORT}"
api_key  = "{KEY}"
"""
    config_path = Path("/tmp/svg-remote-snippet.toml")
    config_path.write_text(toml)

    env = {
        **os.environ,
        "SVG_MCP_ENGINE_KIND": "mlx",
        "SVG_MCP_SERVER_API_KEY": KEY,
        "SVG_MCP_SERVER_PORT": str(PORT),
    }
    server = subprocess.Popen(
        [str(REPO / ".venv/bin/svg-http-server")],
        env={**env, "SVG_MCP_SERVER_HOST": "127.0.0.1"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.time() + 90
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=2):
                    break
            except (urllib.error.URLError, OSError):
                time.sleep(0.5)
        else:
            print("FAIL: server not healthy")
            return 1

        async def probe():
            # the README snippet, executed: command + svg.toml argument
            params = StdioServerParameters(
                command=str(REPO / ".venv/bin/image-utils-mcp"),
                args=[str(config_path)],
                env={**os.environ, "VIRTUAL_ENV": str(REPO / ".venv")},
            )
            async with stdio_client(params) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    tools = await session.list_tools()
                    call = await session.call_tool(
                        "image_to_svg",
                        {"mode": "model", "image_base64": diagram_b64()},
                    )
                    return [t.name for t in tools.tools], call

        names, call = asyncio.run(probe())
        assert "image_to_svg" in names
        assert not call.is_error, call
        text = call.content[0].text
        ElementTree.fromstring(text[text.index("<svg") :])
        print("OK: README remote snippet executed (spawned image-utils-mcp -> http-server -> SVG)")
        return 0
    finally:
        server.kill()


if __name__ == "__main__":
    sys.exit(main())
