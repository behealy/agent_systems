"""Tool registry and the image_to_svg tool (image-to-svg spec).

Adapters (MCP, HTTP) see only ``list_tools()`` / ``call_tool()``; all
behavior lives here so both interfaces stay thin.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from xml.etree import ElementTree

from . import engines_vtracer  # noqa: F401  (registers the vtracer engine)
from .config import Config
from .engines import GenerationParams, ModelEngine, TraceEngine, create_engine
from .errors import ConversionError
from .images import load_image
from .output import extract_svg
from .preprocess import MODEL_PROMPT, preprocess
from .worker import SingleFlight

logger = logging.getLogger("svg_core.tools")

IMAGE_TO_SVG_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "image_path": {
            "type": "string",
            "description": "Path to a local image file (mutually exclusive with image_base64)",
        },
        "image_base64": {
            "type": "string",
            "description": "Base64-encoded raster image bytes (PNG/JPEG/WebP/GIF/BMP/TIFF)",
        },
        "mode": {
            "type": "string",
            "enum": ["model", "trace"],
            "default": "model",
            "description": (
                "'model': generative Unlimited-SVG inference (needs a configured "
                "model backend; best for photos/diagrams/complex art). "
                "'trace': instant CPU algorithmic vectorization (works everywhere; "
                "best for logos/line art/flat graphics)."
            ),
        },
        "temperature": {
            "type": ["number", "string"],
            "description": (
                "model mode: 0=greedy default; presets 'diagram' (0.2) / 'photo' (0.65) "
                "or a number 0.0-2.0"
            ),
        },
        "max_tokens": {
            "type": "integer",
            "description": "model mode: max new tokens (default 30000)",
        },
        "color_mode": {
            "type": "string",
            "enum": ["auto", "binary", "color"],
            "description": "trace mode: black/white vs color tracing (default auto)",
        },
        "number_of_colors": {
            "type": "integer",
            "description": "trace mode (color): maximum distinct fill colors",
        },
        "filter_speckle": {
            "type": "integer",
            "description": "trace mode: minimum speckle size to keep (default 4)",
        },
        "simplify": {
            "type": "number",
            "description": "trace mode: path simplification tolerance",
        },
    },
    "required": [],
}


@dataclass
class Tool:
    name: str
    description: str
    input_schema: dict[str, Any]
    handler: Callable[[dict[str, Any]], dict[str, Any]]


@dataclass
class ToolRegistry:
    config: Config
    _tools: dict[str, Tool] = field(default_factory=dict)
    _model_engine: object | None = field(default=None, repr=False)  # None=unset
    _flight: SingleFlight | None = None

    def __post_init__(self) -> None:
        self.register(
            Tool(
                name="image_to_svg",
                description=(
                    "Convert a raster image to an SVG document. mode='model' runs "
                    "Unlimited-SVG generative conversion via the configured backend; "
                    "mode='trace' does instant algorithmic tracing (no backend needed)."
                ),
                input_schema=IMAGE_TO_SVG_SCHEMA,
                handler=self._image_to_svg,
            )
        )

    def register(self, tool: Tool) -> None:
        self._tools[tool.name] = tool

    def list_tools(self) -> list[dict[str, Any]]:
        return [
            {"name": t.name, "description": t.description, "inputSchema": t.input_schema}
            for t in self._tools.values()
        ]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        tool = self._tools.get(name)
        if tool is None:
            raise ConversionError(
                "input",
                f"unknown tool {name!r}; valid tools: {sorted(self._tools)}",
            )
        return tool.handler(arguments)

    # -- handlers ---------------------------------------------------------

    def _image_to_svg(self, arguments: dict[str, Any]) -> dict[str, Any]:
        mode = arguments.get("mode", "model")
        if mode not in ("model", "trace"):
            raise ConversionError("input", f"mode must be 'model' or 'trace', got {mode!r}")
        image = load_image(
            path=arguments.get("image_path"),
            data_base64=arguments.get("image_base64"),
        )
        if mode == "trace":
            svg = self._run_trace(image, arguments)
        else:
            svg = self._run_model(image, arguments)
        return {"svg": svg}

    def _run_trace(self, image, arguments: dict[str, Any]) -> str:
        options = {
            k: arguments[k]
            for k in ("color_mode", "number_of_colors", "filter_speckle", "simplify")
            if k in arguments
        }
        engine = create_engine("vtracer", self.config)
        if not isinstance(engine, TraceEngine):  # pragma: no cover
            raise ConversionError("internal", "vtracer engine does not implement tracing")
        try:
            return engine.trace(image, options)
        except ValueError as exc:  # bad trace options -> input error
            raise ConversionError("input", str(exc)) from exc

    def _run_model(self, image, arguments: dict[str, Any]) -> str:
        if self.config.backend == "remote" and self.config.remote.target == "service":
            import base64

            from .images import to_png_bytes
            from .service_client import ServiceBackend

            forwarded = {
                k: v
                for k, v in arguments.items()
                if k not in ("image_path", "image_base64")
            }
            forwarded["mode"] = "model"
            if self.config.remote.model:
                forwarded.setdefault("model", self.config.remote.model)
            image_b64 = base64.b64encode(to_png_bytes(image)).decode()
            result = ServiceBackend(self.config).invoke(
                "image_to_svg", {"image_base64": image_b64, **forwarded}
            )
            svg = result.get("svg", "")
            # the service already extracted/validated; re-check parseability
            try:
                ElementTree.fromstring(svg)
            except ElementTree.ParseError as exc:
                raise ConversionError(
                    "invalid-output", f"remote service returned non-parsing SVG: {exc}"
                ) from exc
            return svg
        engine = self._get_model_engine()
        prepared = preprocess(image)
        raw_temp = arguments.get("temperature")
        if isinstance(raw_temp, (int, float)):
            temperature = float(raw_temp)
        elif isinstance(raw_temp, str):
            from .config import TEMPERATURE_PRESETS

            if raw_temp not in TEMPERATURE_PRESETS:
                raise ConversionError(
                    "input",
                    f"unknown temperature preset {raw_temp!r}; valid: "
                    f"{sorted(TEMPERATURE_PRESETS)} or a number",
                )
            temperature = TEMPERATURE_PRESETS[raw_temp]
        else:
            temperature = self.config.resolve_temperature()
        params = GenerationParams(
            prompt=MODEL_PROMPT,
            max_tokens=int(arguments.get("max_tokens", self.config.engine.max_tokens)),
            temperature=temperature,
            timeout_s=float(self.config.engine.timeout_s),
            extra=dict(self.config.engine.extra),
        )
        logger.info(
            "model run: engine=%s temperature=%s max_tokens=%s",
            engine.kind,
            temperature,
            params.max_tokens,
        )
        assert self._flight is not None
        raw = self._flight.submit(
            lambda: engine.generate(prepared, params), params.timeout_s  # type: ignore[union-attr]
        )
        return extract_svg(raw, engine_kind=engine.kind)  # type: ignore[attr-defined]

    def _get_model_engine(self) -> ModelEngine:
        if self._model_engine is None:
            kind = self.config.engine.kind
            if kind == "vtracer" and self.config.backend == "remote":
                kind = "openai"
            if kind == "vtracer":
                raise ConversionError(
                    "backend-unavailable",
                    "no model engine is configured for this deployment "
                    "(model mode requires backend/engine configuration; "
                    "trace mode works without one)",
                )
            engine = create_engine(kind, self.config)
            if not isinstance(engine, ModelEngine):
                raise ConversionError(
                    "backend-unavailable",
                    f"engine {kind!r} does not implement model generation",
                )
            self._model_engine = engine
            if self._flight is None:
                self._flight = SingleFlight(name=kind)
        return self._model_engine  # type: ignore[return-value]


def build_registry(config: Config) -> ToolRegistry:
    return ToolRegistry(config=config)
