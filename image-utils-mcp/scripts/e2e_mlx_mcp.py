"""Task 9.1: end-to-end MCP(local, mlx) -> core -> valid SVG for two image
types, recording timings/quality notes for docs/benchmarks.md.

usage: .venv/bin/python scripts/e2e_mlx_mcp.py
"""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import sys
import time
from xml.etree import ElementTree

from PIL import Image, ImageDraw

from svg_core.config import Config
from svg_core.tools import ToolRegistry
from svg_mcp_server.__main__ import build_server

logging.basicConfig(level=logging.INFO, stream=sys.stderr)


def diagram_b64() -> str:
    img = Image.new("RGB", (512, 512), "white")
    d = ImageDraw.Draw(img)
    d.ellipse((96, 96, 416, 416), fill=(220, 40, 40), outline=(10, 10, 10), width=6)
    d.rectangle((200, 40, 312, 90), fill=(30, 90, 220))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def photo_b64() -> str:
    img = Image.new("RGB", (256, 256), (30, 60, 120))
    d = ImageDraw.Draw(img)
    for r, color in [(110, (240, 180, 60)), (80, (220, 120, 40)), (50, (200, 70, 30))]:
        d.ellipse((128 - r, 140 - r, 128 + r, 140 + r), fill=color)
    d.rectangle((0, 190, 256, 256), fill=(60, 110, 60))
    img = img.filter(__import__("PIL.ImageFilter", fromlist=["GaussianBlur"]).GaussianBlur(2))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def main() -> int:
    cfg = Config()
    cfg.engine.kind = "mlx"
    cfg.engine.quant = "8bit"
    cfg.engine.timeout_s = 1800
    registry = ToolRegistry(config=cfg)
    server = build_server(registry)

    for label, b64, preset in (
        ("diagram(circle fixture)", diagram_b64(), "diagram"),
        ("photo(sunset blobs)", photo_b64(), "photo"),
    ):
        t0 = time.time()
        result = asyncio.run(
            server.call_tool(
                "image_to_svg",
                {"mode": "model", "image_base64": b64, "temperature": preset},
            )
        )
        dt = time.time() - t0
        text = "".join(c.text for c in result.content if getattr(c, "text", None))
        svg = text[text.index("<svg") :]
        root = ElementTree.fromstring(svg)
        paths = len(root.findall(".//{http://www.w3.org/2000/svg}path"))
        print(f"RESULT|{label}|temperature={preset}|{dt:.1f}s|{len(svg)} chars|{paths} paths")
    print("OK: both fixtures produced valid SVG via MCP+MLX")
    return 0


if __name__ == "__main__":
    sys.exit(main())
