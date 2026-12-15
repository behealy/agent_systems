"""Engine abstraction and registry (design D2; inference-backends spec).

Two narrow protocols:

- ``ModelEngine.generate(image, params) -> raw text``  — takes the core-
  preprocessed PIL image and generation params, returns raw model output
  text (the caller extracts/validates the SVG).
- ``TraceEngine.trace(image, options) -> svg text``    — algorithmic
  vectorization; no model, no network.

An engine implements one or the other (vtracer: trace; mlx/bnb/openai:
model). Engines are constructed from ``EngineConfig`` via the registry,
so adding an engine touches only this module and the config catalog.
"""

from __future__ import annotations

import contextlib
import importlib
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

from PIL import Image

from .config import (
    ENGINE_KINDS,  # re-export: single source of valid kinds
    Config,
)
from .errors import ConversionError


@dataclass
class GenerationParams:
    """Everything a model engine needs after core preprocessing (design D3)."""

    prompt: str
    max_tokens: int
    temperature: float          # 0.0 => greedy
    timeout_s: float
    extra: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class ModelEngine(Protocol):
    kind: str

    def generate(self, image: Image.Image, params: GenerationParams) -> str: ...


@runtime_checkable
class TraceEngine(Protocol):
    kind: str

    def trace(self, image: Image.Image, options: dict[str, Any]) -> str: ...


EngineFactory = Callable[[Config], Any]

_REGISTRY: dict[str, EngineFactory] = {}


def register_engine(kind: str, factory: EngineFactory) -> None:
    """Register a factory building an engine for `kind` from a full Config."""
    if kind not in ENGINE_KINDS:
        raise ValueError(f"engine kind must be one of {ENGINE_KINDS}, got {kind!r}")
    _REGISTRY[kind] = factory


def create_engine(kind: str, config: Config) -> Any:
    if kind not in ENGINE_KINDS:
        raise ConversionError(
            "backend-unavailable",
            f"engine kind must be one of {ENGINE_KINDS}, got {kind!r}",
        )
    factory = _REGISTRY.get(kind)
    if factory is None:
        # lazy import: heavy engines register themselves on import
        with contextlib.suppress(ImportError):
            importlib.import_module(f".engines_{kind}", __package__)
        factory = _REGISTRY.get(kind)
    if factory is None:
        raise ConversionError(
            "backend-unavailable",
            f"engine {kind!r} is not available in this installation "
            "(its optional dependencies may not be installed)",
        )
    return factory(config)


def available_engine_kinds() -> tuple[str, ...]:
    return ENGINE_KINDS
