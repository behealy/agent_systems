"""Model artifact catalog + cache (design D7; inference-backends spec).

Maps (engine, quantization) to the files an engine needs and fetches them
into a local cache with reuse, so deployments never hand-run `hf download`.

Artifacts are large (1.6-6.7 GB). Nothing here downloads at import time;
engines call ``ensure_artifact`` at preload or first use.
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from .config import DEFAULT_QUANT, EngineConfig

#: HF_ENDPOINT-compatible base for direct file downloads of community repos.
HF_BASE = os.environ.get("HF_ENDPOINT", "https://huggingface.co")


@dataclass
class ArtifactSpec:
    """One engine+quant combination's files."""

    engine: str
    quant: str
    repo: str                      # HF repo id, or "local" for HF-hub ids
    files: tuple[str, ...]         # paths within the repo
    repo_type: str = "model"       # informational
    resolve_from_hub: bool = True  # False -> engine resolves at runtime (e.g. HF id)
    snapshot: bool = False         # True -> fetch whole repo (tokenizer/config/weights)
    note: str = ""


class DownloadError(RuntimeError):
    """Artifact could not be fetched."""


_SOCKET_TIMEOUT_S = 60.0  # per socket op; large files stream fine


@dataclass
class ArtifactManager:
    cache_dir: Path
    on_progress: Callable[[str, float, float], None] | None = None
    fetched: list[Path] = field(default_factory=list, repr=False)

    @property
    def manifest_path(self) -> Path:
        return self.cache_dir / "manifest.json"

    # -- cache bookkeeping -------------------------------------------------

    def _load_manifest(self) -> dict:
        try:
            return json.loads(self.manifest_path.read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    def _save_manifest(self, manifest: dict) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.manifest_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(manifest, indent=2, sort_keys=True))
        tmp.replace(self.manifest_path)

    def cached_path(self, spec: ArtifactSpec, filename: str) -> Path:
        key = _sha256(f"{spec.repo}/{filename}")[:16]
        return self.cache_dir / key / filename

    # -- public API --------------------------------------------------------

    def ensure(self, spec: ArtifactSpec) -> dict[str, Path]:
        """Return {filename: local path} for `spec`, downloading what's missing.

        Files whose recorded sha256 matches are reused untouched. A file on
        disk whose size disagrees with the manifest is re-fetched (guards
        against truncated/interrupted downloads). Snapshot specs return
        {"": repo_dir} after a whole-repo fetch.
        """
        if not spec.resolve_from_hub:
            return {}  # engine resolves by HF repo id at load time
        if spec.snapshot:
            repo_dir = self.cache_dir / _sha256(spec.repo)[:16] / spec.repo.replace("/", "__")
            if not (repo_dir / ".complete").exists():
                self._snapshot(spec.repo, repo_dir)
                (repo_dir / ".complete").touch()
                self.fetched.append(repo_dir)
            return {"": repo_dir}
        manifest = self._load_manifest()
        out: dict[str, Path] = {}
        for filename in spec.files:
            dest = self.cached_path(spec, filename)
            url = f"{HF_BASE}/{spec.repo}/resolve/main/{filename}"
            entry = manifest.get(str(dest))
            if entry is not None and dest.exists() and dest.stat().st_size == entry["size"]:
                out[filename] = dest
                continue
            if dest.exists():  # size mismatch or no record: refetch
                dest.unlink()
            self._download(url, dest)
            manifest[str(dest)] = {
                "url": url,
                "size": dest.stat().st_size,
                "sha256": _sha256_file(dest),
            }
            self._save_manifest(manifest)
            self.fetched.append(dest)
            out[filename] = dest
        return out

    def _snapshot(self, repo: str, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            _hub_snapshot_download(
                repo_id=repo,
                repo_type="model",
                local_dir=str(dest),
                tqdm_class=_TqdmProgress(self.on_progress) if self.on_progress else None,
            )
        except Exception as exc:  # hf hub raises many types; normalize
            raise DownloadError(f"could not fetch snapshot of {repo}: {exc}") from exc

    def _download(self, url: str, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        request = urllib.request.Request(url, headers={"User-Agent": "svg-mcp"})
        try:
            with (
                urllib.request.urlopen(request, timeout=_SOCKET_TIMEOUT_S) as response,
                open(tmp, "wb") as out_file,
            ):
                total = int(response.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = response.read(1 << 20)
                    if not chunk:
                        break
                    out_file.write(chunk)
                    done += len(chunk)
                    if self.on_progress:
                        self.on_progress(dest.name, done, total)
        except (urllib.error.URLError, OSError) as exc:
            tmp.unlink(missing_ok=True)
            raise DownloadError(f"could not download {url}: {exc}") from exc
        tmp.replace(dest)


class _TqdmProgress:
    """tqdm_class factory: forwards (desc, bytes_done, bytes_total) to callback."""

    def __init__(self, callback):
        self._cb = callback

    def __call__(self, iterable=None, total=None, desc="", unit="B", **kwargs):
        outer = self

        class _Tqdm:
            def __init__(self):
                self.n = 0
                self.total = total or 0
                self.desc = desc or ""

            def __iter__(self):
                return iter(iterable if iterable is not None else [])

            def update(self, n=1):
                self.n += n
                outer._cb(self.desc, self.n, self.total)

            def set_description(self, desc="", refresh=True):
                self.desc = desc
                self.n = 0

            def set_total(self, total):
                self.total = total

            def set_lock(self, lock=None):
                pass

            def close(self):
                pass

            def write(self, msg):
                pass

            def __getattr__(self, name):
                # tolerate any other tqdm API hf-hub happens to call
                return lambda *a, **k: None

            def __enter__(self):
                return self

            def __exit__(self, *args):
                self.close()

        return _Tqdm()


def _hub_snapshot_download(**kwargs):
    from huggingface_hub import snapshot_download

    return snapshot_download(**kwargs)


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def default_cache_dir() -> Path:
    configured = os.environ.get("SVG_MCP_CACHE_DIR")
    if configured:
        return Path(configured).expanduser()
    return Path.home() / ".cache" / "svg-mcp"


def manager_from(engine: EngineConfig, on_progress=None) -> ArtifactManager:
    cache = Path(engine.cache_dir).expanduser() if engine.cache_dir else default_cache_dir()
    return ArtifactManager(cache_dir=cache, on_progress=on_progress)


# -- catalog -----------------------------------------------------------------

#: quant -> (repo, files) per engine. Defaults per design D7:
#: MLX 8-bit, GGUF Q5_K_M + F16 mmproj, HF BF16 for bnb (quantized at load).
CATALOG: dict[str, dict[str, ArtifactSpec]] = {
    "mlx": {
        "8bit": ArtifactSpec(
            engine="mlx",
            quant="8bit",
            repo="Xylolabs/Unlimited-SVG-MLX-8bit",
            files=(),
            snapshot=True,
            note="quantized MLX build; full repo (weights, config, tokenizer)",
        ),
        "4bit": ArtifactSpec(
            engine="mlx",
            quant="4bit",
            repo="Xylolabs/Unlimited-SVG-MLX-4bit",
            files=(),
            snapshot=True,
        ),
        "bf16": ArtifactSpec(
            engine="mlx",
            quant="bf16",
            repo="Xylolabs/Unlimited-SVG-MLX-bf16",
            files=(),
            snapshot=True,
        ),
    },
    "openai": {
        # The remote host owns its weights; nothing to cache locally.
        "": ArtifactSpec(
            engine="openai",
            quant="",
            repo="local",
            files=(),
            resolve_from_hub=False,
            note="remote OpenAI-compatible server holds the model",
        ),
    },
    "transformers_bnb": {
        "4bit": ArtifactSpec(
            engine="transformers_bnb",
            quant="4bit",
            repo="baidu/Unlimited-SVG",
            files=("config.json",),
            resolve_from_hub=False,
            note="safetensors fetched by huggingface_hub at load; quantized in memory",
        ),
    },
    "vtracer": {
        "": ArtifactSpec(
            engine="vtracer", quant="", repo="local", files=(), resolve_from_hub=False
        )
    },
}


def unknown_quant_error(engine: str, quant: str) -> str:
    options = sorted(CATALOG.get(engine, {}))
    return f"engine {engine!r} has no quantization {quant!r}; available: {options}"


def spec_for(engine_cfg: EngineConfig) -> ArtifactSpec:
    """Resolve (engine kind, quant[, model override]) to an ArtifactSpec."""
    quant = engine_cfg.quant or DEFAULT_QUANT.get(engine_cfg.kind, "")
    by_quant = CATALOG.get(engine_cfg.kind)
    if by_quant is None:
        raise DownloadError(f"no artifact catalog for engine {engine_cfg.kind!r}")
    if quant not in by_quant:
        raise DownloadError(unknown_quant_error(engine_cfg.kind, quant))
    spec = by_quant[quant]
    if engine_cfg.model:  # explicit repo override from config
        spec = ArtifactSpec(**{**spec.__dict__, "repo": engine_cfg.model})
    return spec
