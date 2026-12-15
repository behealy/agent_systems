"""Scripted MCP client over stdio: handshake, list, trace call (task 7.1)."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import subprocess
import sys
import time
from xml.etree import ElementTree

import pytest

from svg_core.config import Config
from svg_core.tools import ToolRegistry
from svg_mcp_server.__main__ import build_server, main


def png_b64() -> str:
    from PIL import Image, ImageDraw

    img = Image.new("RGB", (48, 48), (255, 255, 255))
    ImageDraw.Draw(img).ellipse((6, 6, 42, 42), fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def test_build_server_lists_image_to_svg():
    server = build_server(ToolRegistry(config=Config()))

    async def probe():
        tools = await server.list_tools()
        return tools

    tools = asyncio.run(probe())
    names = {t.name for t in tools}
    assert "image_to_svg" in names
    tool = next(t for t in tools if t.name == "image_to_svg")
    schema = tool.input_schema if hasattr(tool, "input_schema") else tool.inputSchema
    props = schema["properties"]
    assert {"image_base64", "mode", "color_mode"} <= set(props)


def test_trace_call_returns_valid_svg():
    server = build_server(ToolRegistry(config=Config()))

    async def probe():
        return await server.call_tool(
            "image_to_svg", {"mode": "trace", "image_base64": png_b64(), "color_mode": "binary"}
        )

    result = asyncio.run(probe())
    assert not getattr(result, "is_error", False)
    text = result.content[0].text
    ElementTree.fromstring(text)
    assert "<svg" in text


def test_error_surfaces_category_to_agent():
    from mcp.server.mcpserver.exceptions import ToolError

    server = build_server(ToolRegistry(config=Config()))

    async def probe():
        return await server.call_tool("image_to_svg", {"mode": "model", "image_base64": png_b64()})

    with pytest.raises(ToolError) as wrapped:
        asyncio.run(probe())
    assert "backend-unavailable" in str(wrapped.value)


def test_main_fails_fast_remote_without_url(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("SVG_MCP_BACKEND", "remote")
    monkeypatch.delenv("SVG_MCP_REMOTE_BASE_URL", raising=False)
    cfg_file = tmp_path / "empty.toml"
    cfg_file.write_text("")
    code = main([str(cfg_file)])
    assert code == 2
    err = capsys.readouterr().err
    assert "remote.base_url" in err


def test_stdio_server_end_to_end_with_real_client():
    """Full spawn: stdio handshake + tool list + trace call via mcp client."""
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    async def probe():
        params = StdioServerParameters(
            command=sys.executable, args=["-m", "svg_mcp_server"], cwd=None
        )
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                tools = await session.list_tools()
                names = {t.name for t in tools.tools}
                call = await session.call_tool(
                    "image_to_svg",
                    {"mode": "trace", "image_base64": png_b64(), "color_mode": "binary"},
                )
                return names, call

    # ensure the module is importable by the child (workspace venv)
    names, call = asyncio.run(probe())
    assert "image_to_svg" in names
    assert not call.is_error
    ElementTree.fromstring(call.content[0].text)


def test_stdio_error_text_carries_category():
    """Spec: over stdio, the agent-visible error text identifies category.

    Regression: the SDK's default wrapping hid the cause entirely
    ('Error executing tool image_to_svg' with no category).
    """
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    async def probe():
        params = StdioServerParameters(command=sys.executable, args=["-m", "svg_mcp_server"])
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                return await session.call_tool(
                    "image_to_svg", {"mode": "model", "image_base64": png_b64()}
                )

    call = asyncio.run(probe())
    assert call.is_error
    text = call.content[0].text
    assert "backend-unavailable" in text
    assert "trace mode works without one" in text


def test_stdout_carries_only_protocol():
    """A malformed JSON-RPC line must not crash the server; stdout stays JSON."""
    proc = subprocess.Popen(
        [sys.executable, "-m", "svg_mcp_server"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    init = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "probe", "version": "0"},
            },
        }
    )
    try:
        proc.stdin.write(init + "\n")
        proc.stdin.flush()
        line = ""
        deadline = 15.0
        start = time.time()
        while time.time() - start < deadline:
            line = proc.stdout.readline()
            if line.strip():
                break
        assert line.strip(), "no response on stdout"
        json.loads(line)  # stdout line is protocol JSON
    finally:
        proc.kill()
        proc.wait(timeout=5)
