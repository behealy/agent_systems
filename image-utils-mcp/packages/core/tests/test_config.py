"""Configuration schema tests (design D8, inference-backends spec)."""

from __future__ import annotations

import pytest

from svg_core.config import Config, ConfigError, load_config


def test_defaults_are_loopback_local(tmp_path, monkeypatch):
    monkeypatch.delenv("SVG_MCP_SERVER_API_KEY", raising=False)
    cfg = load_config()
    assert cfg.backend == "local"
    assert cfg.engine.kind == "vtracer"
    assert cfg.server.host == "127.0.0.1"
    assert cfg.server.api_key == ""


def test_toml_file_is_parsed(tmp_path):
    path = tmp_path / "svg.toml"
    path.write_text(
        'backend = "remote"\n'
        "[remote]\n"
        'target = "service"\n'
        'base_url = "http://gpu-box:8321"\n'
        'api_key = "secret"\n'
        "[engine]\n"
        'kind = "openai"\n'
        "timeout_s = 60\n"
    )
    cfg = load_config(path)
    assert cfg.backend == "remote"
    assert cfg.remote.base_url == "http://gpu-box:8321"
    assert cfg.engine.kind == "openai"
    assert cfg.engine.timeout_s == 60


def test_environment_overrides_file(tmp_path, monkeypatch):
    path = tmp_path / "svg.toml"
    path.write_text("[server]\nport = 8321\n")
    monkeypatch.setenv("SVG_MCP_SERVER_PORT", "9999")
    monkeypatch.setenv("SVG_MCP_BACKEND", "local")
    assert load_config(path).server.port == 9999


def test_unknown_engine_kind_is_rejected(monkeypatch):
    monkeypatch.setenv("SVG_MCP_ENGINE_KIND", "tensorflow")
    with pytest.raises(ConfigError) as err:
        load_config()
    message = str(err.value)
    assert "tensorflow" in message
    for kind in ("mlx", "transformers_bnb", "openai", "vtracer"):
        assert kind in message


def test_unknown_config_key_is_rejected(tmp_path):
    path = tmp_path / "svg.toml"
    path.write_text('[remote]\nbse_url = "http://x"\n')
    with pytest.raises(ConfigError, match="remote.bse_url"):
        load_config(path)


def test_remote_requires_base_url(monkeypatch):
    monkeypatch.delenv("SVG_MCP_REMOTE_BASE_URL", raising=False)
    monkeypatch.setenv("SVG_MCP_BACKEND", "remote")
    with pytest.raises(ConfigError, match="remote.base_url is not set"):
        load_config()


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        ("http://host:8321", True),
        ("https://host/v1", True),
        ("gpu-box:8321", False),
        ("ftp://host", False),
    ],
)
def test_remote_base_url_must_be_http(monkeypatch, url, ok):
    monkeypatch.setenv("SVG_MCP_BACKEND", "remote")
    monkeypatch.setenv("SVG_MCP_REMOTE_BASE_URL", url)
    monkeypatch.setenv("SVG_MCP_REMOTE_API_KEY", "k")
    if ok:
        assert load_config().remote.base_url == url
    else:
        with pytest.raises(ConfigError, match="not a valid http"):
            load_config()


def test_temperature_presets_resolve():
    cfg = Config()
    cfg.engine.temperature = "photo"
    assert cfg.resolve_temperature() == pytest.approx(0.65)
    cfg.engine.temperature = 0.1
    assert cfg.resolve_temperature() == pytest.approx(0.1)
    cfg.engine.temperature = "vibes"
    with pytest.raises(ConfigError, match="temperature preset"):
        cfg.resolve_temperature()


def test_remote_backend_rejects_local_engine_kind(monkeypatch):
    monkeypatch.setenv("SVG_MCP_BACKEND", "remote")
    monkeypatch.setenv("SVG_MCP_REMOTE_BASE_URL", "http://host:8321")
    monkeypatch.setenv("SVG_MCP_REMOTE_API_KEY", "k")
    monkeypatch.setenv("SVG_MCP_ENGINE_KIND", "mlx")
    with pytest.raises(ConfigError, match="in-process local engine"):
        load_config()
    monkeypatch.setenv("SVG_MCP_ENGINE_KIND", "transformers_bnb")
    with pytest.raises(ConfigError, match="in-process local engine"):
        load_config()
    monkeypatch.setenv("SVG_MCP_ENGINE_KIND", "openai")
    assert load_config().engine.kind == "openai"


def test_env_temperature_accepts_preset_and_rejects_garbage(monkeypatch):
    monkeypatch.setenv("SVG_MCP_ENGINE_TEMPERATURE", "photo")
    assert load_config().resolve_temperature() == pytest.approx(0.65)
    monkeypatch.setenv("SVG_MCP_ENGINE_TEMPERATURE", "0.3")
    assert load_config().resolve_temperature() == pytest.approx(0.3)
    monkeypatch.setenv("SVG_MCP_ENGINE_TEMPERATURE", "vibes")
    with pytest.raises(ConfigError, match="temperature preset"):
        load_config()
    monkeypatch.setenv("SVG_MCP_ENGINE_TEMPERATURE", "photo")
    monkeypatch.setenv("SVG_MCP_SERVER_PORT", "not-a-port")
    with pytest.raises(ConfigError, match="integer"):
        load_config()
