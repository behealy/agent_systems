"""Configuration schema for image-utils-mcp deployments (design D8).

One config file (TOML) + environment overrides, consumed by both the MCP
and HTTP adapters. Sections:

    backend       "local" | "remote"
    remote        target ("service" | "openai"), base_url, api_key, model,
                  extra_flags        [only when backend = "remote"]
    engine        kind (mlx | transformers_bnb | openai | vtracer),
                  model, quant, cache_dir, timeout_s, max_tokens,
                  temperature         [model engine when backend = "local"]
    server        host, port, api_key, queue_depth   [http-server only]
"""

from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

BACKENDS = ("local", "remote")
REMOTE_TARGETS = ("service", "openai")
ENGINE_KINDS = ("mlx", "transformers_bnb", "openai", "vtracer")

#: Temperature guidance from the model card: exact-detail images low,
#: natural scenes higher (avoids repetitive loops).
TEMPERATURE_PRESETS: dict[str, float] = {"diagram": 0.2, "photo": 0.65}

DEFAULT_TIMEOUT_S = 1800.0  # generous: 30k-token generations on consumer HW
DEFAULT_MAX_TOKENS = 30000
DEFAULT_QUEUE_DEPTH = 4
#: engine-kind -> default quantization (see docs; design D7)
DEFAULT_QUANT = {"mlx": "8bit", "transformers_bnb": "4bit", "openai": ""}


class ConfigError(ValueError):
    """Invalid configuration; message is user-facing and actionable."""


@dataclass
class RemoteConfig:
    target: str = "service"
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    extra_flags: dict[str, Any] = field(default_factory=dict)


@dataclass
class EngineConfig:
    kind: str = "vtracer"
    model: str = ""          # HF repo id / artifact id; "" -> catalog default
    quant: str = ""          # "" -> DEFAULT_QUANT[kind]
    cache_dir: str = ""      # "" -> platform cache dir (see artifacts module)
    timeout_s: float = DEFAULT_TIMEOUT_S
    max_tokens: int = DEFAULT_MAX_TOKENS
    temperature: float | str = 0.0  # 0 = greedy; or preset name/number
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class ServerConfig:
    host: str = "127.0.0.1"
    port: int = 8321
    api_key: str = ""
    queue_depth: int = DEFAULT_QUEUE_DEPTH


@dataclass
class Config:
    backend: str = "local"
    remote: RemoteConfig = field(default_factory=RemoteConfig)
    engine: EngineConfig = field(default_factory=EngineConfig)
    server: ServerConfig = field(default_factory=ServerConfig)

    def resolve_temperature(self) -> float:
        t = self.engine.temperature
        if isinstance(t, str):
            try:
                return TEMPERATURE_PRESETS[t]
            except KeyError:
                raise ConfigError(
                    f"unknown temperature preset {t!r}; "
                    f"valid: {sorted(TEMPERATURE_PRESETS)} or a number"
                ) from None
        return float(t)


def _validate(cfg: Config) -> Config:
    if cfg.backend not in BACKENDS:
        raise ConfigError(f"backend must be one of {BACKENDS}, got {cfg.backend!r}")
    if cfg.engine.kind not in ENGINE_KINDS:
        raise ConfigError(
            f"engine kind must be one of {ENGINE_KINDS}, got {cfg.engine.kind!r}"
        )
    if cfg.backend == "remote":
        if cfg.remote.target not in REMOTE_TARGETS:
            raise ConfigError(
                f"remote.target must be one of {REMOTE_TARGETS}, "
                f"got {cfg.remote.target!r}"
            )
        if cfg.engine.kind in ("mlx", "transformers_bnb"):
            raise ConfigError(
                f"engine.kind {cfg.engine.kind!r} is an in-process local engine "
                "but backend is 'remote'; set engine.kind = 'openai' (or omit "
                "it) and point remote.base_url at the machine running inference"
            )
        if not cfg.remote.base_url:
            raise ConfigError(
                "backend is 'remote' but remote.base_url is not set; "
                "set remote.base_url (or env SVG_MCP_REMOTE_BASE_URL) to the "
                "svg-http-server or OpenAI-compatible endpoint"
            )
        parsed = urlparse(cfg.remote.base_url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ConfigError(
                f"remote.base_url is not a valid http(s) URL: {cfg.remote.base_url!r}"
            )
        if cfg.remote.target == "service" and not cfg.remote.api_key:
            raise ConfigError(
                "remote.target 'service' requires remote.api_key "
                "(or env SVG_MCP_REMOTE_API_KEY)"
            )
    if not (0.0 <= cfg.resolve_temperature() <= 2.0):
        raise ConfigError("temperature must be within 0.0-2.0")
    return cfg


_ENV_OVERRIDES: dict[str, tuple[str, ...]] = {
    "SVG_MCP_BACKEND": ("backend",),
    "SVG_MCP_ENGINE_KIND": ("engine", "kind"),
    "SVG_MCP_ENGINE_MODEL": ("engine", "model"),
    "SVG_MCP_ENGINE_QUANT": ("engine", "quant"),
    "SVG_MCP_ENGINE_CACHE_DIR": ("engine", "cache_dir"),
    "SVG_MCP_ENGINE_TIMEOUT_S": ("engine", "timeout_s"),
    "SVG_MCP_ENGINE_MAX_TOKENS": ("engine", "max_tokens"),
    "SVG_MCP_ENGINE_TEMPERATURE": ("engine", "temperature"),
    "SVG_MCP_REMOTE_TARGET": ("remote", "target"),
    "SVG_MCP_REMOTE_BASE_URL": ("remote", "base_url"),
    "SVG_MCP_REMOTE_API_KEY": ("remote", "api_key"),
    "SVG_MCP_REMOTE_MODEL": ("remote", "model"),
    "SVG_MCP_SERVER_HOST": ("server", "host"),
    "SVG_MCP_SERVER_PORT": ("server", "port"),
    "SVG_MCP_SERVER_API_KEY": ("server", "api_key"),
    "SVG_MCP_SERVER_QUEUE_DEPTH": ("server", "queue_depth"),
}


def _coerce(current: Any, raw: str) -> Any:
    if isinstance(current, bool):
        return raw.lower() in ("1", "true", "yes", "on")
    if isinstance(current, int):
        try:
            return int(raw)
        except ValueError:
            raise ConfigError(f"expected an integer, got {raw!r}") from None
    if isinstance(current, float):
        try:
            return float(raw)
        except ValueError:
            return raw  # string presets like temperature="photo" validated later
    return raw


def load_config(path: str | os.PathLike | None = None) -> Config:
    """Build a Config from an optional TOML file plus environment overrides."""
    cfg = Config()
    if path:
        with open(path, "rb") as f:
            data = tomllib.load(f)
        for section, values in data.items():
            if section == "backend":
                cfg.backend = values if isinstance(values, str) else str(values)
            elif isinstance(values, dict):
                target = getattr(cfg, section, None)
                if target is None:
                    raise ConfigError(f"unknown config section {section!r}")
                for key, value in values.items():
                    if not hasattr(target, key):
                        raise ConfigError(f"unknown config key {section}.{key}")
                    setattr(target, key, value)
            else:
                raise ConfigError(f"unknown config key {section!r}")
    for env_name, parts in _ENV_OVERRIDES.items():
        raw = os.environ.get(env_name)
        if raw is None:
            continue
        obj: Any = cfg
        for part in parts[:-1]:
            obj = getattr(obj, part)
        leaf = parts[-1]
        setattr(obj, leaf, _coerce(getattr(obj, leaf), raw))
    return _validate(cfg)
