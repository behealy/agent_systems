"""MCP stdio server exposing the SVG toolset (mcp-interface spec; tasks 7.1-7.2).

Stdout carries protocol messages only: logging goes to stderr, and the
core's engine downloads likewise.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from collections.abc import Iterable

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from svg_core.config import ConfigError, load_config
from svg_core.errors import ConversionError
from svg_core.tools import ToolRegistry

logger = logging.getLogger("svg_mcp_server")


def build_server(registry: ToolRegistry) -> MCPServer:
    server = MCPServer(
        name="image-utils-mcp",
        instructions=(
            "SVG utilities. image_to_svg converts a raster image to SVG: "
            "mode='trace' is instant CPU algorithmic tracing (logos, line "
            "art); mode='model' runs Unlimited-SVG generative conversion on "
            "the configured backend (local hardware or a remote service)."
        ),
    )

    @server.tool(
        name="image_to_svg",
        description=(
            "Convert a raster image (path or base64) to an SVG document. "
            "mode='trace': instant algorithmic vectorization, works with no "
            "model backend. mode='model': generative Unlimited-SVG "
            "conversion via the configured local or remote engine. Errors "
            "are prefixed with a category like [backend-unavailable]."
        ),
    )
    async def image_to_svg(
        mode: str = "model",
        image_path: str | None = None,
        image_base64: str | None = None,
        temperature: str | float | None = None,
        max_tokens: int | None = None,
        color_mode: str | None = None,
        number_of_colors: int | None = None,
        filter_speckle: int | None = None,
        simplify: float | None = None,
    ) -> str:
        """Return a complete SVG document (or raise with an error category)."""
        arguments = {
            k: v
            for k, v in {
                "mode": mode,
                "image_path": image_path,
                "image_base64": image_base64,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "color_mode": color_mode,
                "number_of_colors": number_of_colors,
                "filter_speckle": filter_speckle,
                "simplify": simplify,
            }.items()
            if v is not None
        }
        # run off the event loop: model generations are long and synchronous;
        # the core's single-flight queue still serializes engine access
        try:
            result = await asyncio.get_running_loop().run_in_executor(
                None, registry.call_tool, "image_to_svg", arguments
            )
        except ConversionError as exc:
            # ToolError (an MCPError) passes through the SDK unchanged, so
            # the agent sees "[category] message" as required by the spec;
            # any other exception would surface as an opaque
            # UnexpectedToolError with the cause hidden in logs.
            logger.warning("image_to_svg failed: %s", exc)
            raise ToolError(str(exc)) from exc
        return str(result["svg"])

    return server


def _silence_stdout_logging() -> None:
    """Never let logging touch stdout (stdio transport is there)."""
    root = logging.getLogger()
    for handler in list(root.handlers):
        if getattr(handler, "stream", None) is sys.stdout:
            root.removeHandler(handler)
    if not root.handlers:
        logging.basicConfig(stream=sys.stderr, level=logging.INFO)


def main(argv: Iterable[str] | None = None) -> int:
    _silence_stdout_logging()
    args = list(argv if argv is not None else sys.argv[1:])
    config_path = os.environ.get("SVG_MCP_CONFIG")
    if args:
        config_path = args[0]
    try:
        config = load_config(config_path)
    except (ConfigError, OSError) as exc:
        print(f"image-utils-mcp: configuration error: {exc}", file=sys.stderr)
        return 2
    registry = ToolRegistry(config=config)
    if config.backend == "remote" and config.remote.target == "openai":
        try:  # fail fast at startup on a broken remote engine definition
            from svg_core.engines import create_engine

            create_engine("openai", config)
        except ConversionError as exc:
            print(f"image-utils-mcp: configuration error: {exc}", file=sys.stderr)
            return 2
    server = build_server(registry)
    logger.info("image-utils-mcp starting (backend=%s)", config.backend)
    server.run(transport="stdio")
    return 0


if __name__ == "__main__":
    sys.exit(main())
