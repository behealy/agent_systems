"""Artifact catalog + cache tests (tasks 4.1, 4.2)."""

from __future__ import annotations

import http.server
import json
import threading
from pathlib import Path

import pytest

import svg_core.artifacts as artifacts
from svg_core.artifacts import (
    ArtifactManager,
    ArtifactSpec,
    DownloadError,
    spec_for,
)
from svg_core.config import DEFAULT_QUANT, EngineConfig

# -- 4.1 catalog --------------------------------------------------------------


def test_catalog_defaults_per_engine():
    assert spec_for(EngineConfig(kind="mlx")).quant == DEFAULT_QUANT["mlx"] == "8bit"
    assert spec_for(EngineConfig(kind="transformers_bnb")).quant == "4bit"
    assert spec_for(EngineConfig(kind="vtracer")).resolve_from_hub is False


def test_quant_override_selects_variant():
    spec = spec_for(EngineConfig(kind="mlx", quant="4bit"))
    assert "4bit" in spec.repo
    spec = spec_for(EngineConfig(kind="mlx", quant="8bit"))
    assert "8bit" in spec.repo


def test_model_override_changes_repo():
    spec = spec_for(EngineConfig(kind="mlx", model="someone/My-MLX-Build"))
    assert spec.repo == "someone/My-MLX-Build"
    assert spec.quant == "8bit"  # default kept


def test_unknown_quant_raises_with_options():
    with pytest.raises(DownloadError, match="available:"):
        spec_for(EngineConfig(kind="mlx", quant="tbs"))


# -- 4.2 download + cache ------------------------------------------------------


@pytest.fixture()
def fake_hub(tmp_path, monkeypatch):
    """Serve artifact files from a local HTTP server; point HF_BASE at it."""
    root = tmp_path / "hub"
    (root / "some" / "repo" / "resolve" / "main").mkdir(parents=True)
    payload = b"WEIGHTS" * 100
    (root / "some" / "repo" / "resolve" / "main" / "weights.bin").write_bytes(payload)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    monkeypatch.setattr(artifacts, "HF_BASE", base)
    yield base, payload
    server.shutdown()


def spec() -> ArtifactSpec:
    return ArtifactSpec(engine="mlx", quant="8bit", repo="some/repo", files=("weights.bin",))


def test_cold_cache_downloads_with_progress(tmp_path, fake_hub):
    _, payload = fake_hub
    events: list[tuple] = []
    mgr = ArtifactManager(
        cache_dir=tmp_path / "cache",
        on_progress=lambda name, done, total: events.append((name, done, total)),
    )
    paths = mgr.ensure(spec())
    assert paths["weights.bin"].read_bytes() == payload
    assert events and events[-1][1] == len(payload)
    manifest = json.loads(mgr.manifest_path.read_text())
    assert manifest[str(paths["weights.bin"])]["size"] == len(payload)
    assert len(mgr.fetched) == 1


def test_warm_cache_performs_no_download(tmp_path, fake_hub, monkeypatch):
    calls = []
    real_manager = ArtifactManager(cache_dir=tmp_path / "cache")
    first = real_manager.ensure(spec())

    def fail_download(self, url, dest):  # noqa: ANN001
        calls.append(url)
        raise AssertionError("must not re-download a valid cached file")

    monkeypatch.setattr(ArtifactManager, "_download", fail_download)
    second = ArtifactManager(cache_dir=tmp_path / "cache")
    again = second.ensure(spec())
    assert again["weights.bin"] == first["weights.bin"]
    assert second.fetched == []
    assert not calls


def test_corrupted_cache_is_refetched(tmp_path, fake_hub):
    mgr = ArtifactManager(cache_dir=tmp_path / "cache")
    paths = mgr.ensure(spec())
    corrupted = paths["weights.bin"]
    original_size = corrupted.stat().st_size
    corrupted.write_bytes(b"x" * (original_size + 1))  # size disagreement
    mgr2 = ArtifactManager(cache_dir=tmp_path / "cache")
    again = mgr2.ensure(spec())
    assert again["weights.bin"].stat().st_size == original_size
    assert len(mgr2.fetched) == 1


def test_download_failure_raises_and_leaves_no_partial(tmp_path, monkeypatch):
    monkeypatch.setattr(artifacts, "HF_BASE", "http://127.0.0.1:1")
    mgr = ArtifactManager(cache_dir=tmp_path / "cache")
    with pytest.raises(DownloadError):
        mgr.ensure(spec())
    assert not list((tmp_path / "cache").rglob("*.part"))
    assert not list((tmp_path / "cache").rglob("weights.bin"))


# -- snapshot specs (MLX builds) ----------------------------------------------


def test_snapshot_spec_fetches_repo_once(tmp_path, monkeypatch):
    calls = []

    def fake_snapshot_download(repo_id, repo_type="model", local_dir=None, tqdm_class=None):
        calls.append(repo_id)
        d = Path(local_dir)
        d.mkdir(parents=True, exist_ok=True)
        (d / "config.json").write_text("{}")
        return local_dir

    monkeypatch.setattr(artifacts, "_hub_snapshot_download", fake_snapshot_download)
    spec = spec_for(EngineConfig(kind="mlx"))
    assert spec.snapshot is True
    mgr = ArtifactManager(cache_dir=tmp_path / "cache")
    out = mgr.ensure(spec)
    assert (out[""] / "config.json").exists()
    assert calls == [spec.repo]
    # second manager reuses the completed snapshot
    mgr2 = ArtifactManager(cache_dir=tmp_path / "cache")
    mgr2.ensure(spec)
    assert calls == [spec.repo]
    assert mgr2.fetched == []
