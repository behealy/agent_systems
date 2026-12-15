# image-utils-mcp

SVG utilities you can self-host: an **MCP server** for agents and a
**REST server** for anything else, sharing one Python core.

> Renamed from `svg-mcp` (absorbed into the agentic-systems monorepo). The
> model cache dir and `SVG_MCP_CACHE_DIR` intentionally keep the old path so
> existing downloaded weights are reused.

First tool: `image_to_svg` — convert a raster image to an SVG document via

- **model**: Baidu [`Unlimited-SVG`](https://huggingface.co/baidu/Unlimited-SVG)
  (MIT; 3.34B MoE, ~0.5B active) generative conversion, or
- **trace**: [vtracer](https://pypi.org/project/vtracer/) algorithmic
  vectorization — instant, CPU-only, **works on every deployment with zero
  setup** (no model, no network).

```
MCP (stdio) ──┐                      ┌─ mlx                 (Mac, in-proc)
              ├── core: tools/engines┼─ transformers_bnb    (CUDA, in-proc)
HTTP (REST) ──┘                      ├─ openai client       (remote server)
                                     └─ vtracer             (trace, anywhere)
```

## Install

Requires Python >= 3.12 and [uv](https://docs.astral.sh/uv/).

```bash
uv sync --all-packages                 # core + servers + trace mode (any OS)
uv sync --all-packages --extra mlx     # + Apple Silicon model inference
uv sync --all-packages --extra cuda    # + NVIDIA model inference (Linux, CUDA 12.8+)
```

Model weights (1.6–6.7 GB depending on engine/quant) download automatically
into `~/.cache/svg-mcp/` on first use (`SVG_MCP_CACHE_DIR` to relocate).
Sizing: MLX 8-bit ≈ 3.9 GB on disk / ~6 GB peak (>=16 GB RAM recommended);
MLX 4-bit ≈ 2.7 GB; GGUF Q5_K_M + F16 mmproj ≈ 3.1 + 0.8 GB. See
[docs/benchmarks.md](docs/benchmarks.md).

## Quick start: MCP server

Trace-only (works anywhere, nothing to configure):

```json
{ "mcpServers": { "svg": { "command": "uv", "args": ["run", "--directory", "/path/to/image-utils-mcp", "image-utils-mcp"] } } }
```

Local model on a Mac (`svg.toml`):

```toml
backend = "local"
[engine]
kind = "mlx"
quant = "8bit"
```

```json
{ "mcpServers": { "svg": { "command": "uv", "args": ["run", "--directory", "/path/to/image-utils-mcp", "image-utils-mcp", "svg.toml"] } } }
```

Remote inference (MCP on your laptop, GPU box running `svg-http-server`):

```toml
backend = "remote"
[remote]
target   = "service"                      # this project's http-server
base_url = "http://gpu-box.lan:8321"
api_key  = "put-a-real-key-here"
```

`target = "openai"` reaches a bare llama.cpp/vLLM server instead; see
[docs/backends.md](docs/backends.md).

## Quick start: HTTP server (the inference box)

```bash
# on the GPU box
cat > server.toml <<'EOF'
backend = "local"
[engine]
kind = "transformers_bnb"     # CUDA (default); "mlx" on Apple Silicon
[server]
host = "0.0.0.0"              # requires api_key, else startup is refused
port = 8321
api_key = "put-a-real-key-here"
EOF
uv run svg-http-server server.toml
curl -s http://localhost:8321/health
```

API details with verified curl examples:
[docs/http-api.md](docs/http-api.md).

## Deployment matrix

| Box | Model engine | Notes |
|-----|--------------|-------|
| Mac (Apple Silicon) | `mlx` in-process | verified on M1 Pro: ~9 s simple image, ~6 GB peak |
| RTX 5060 Ti 16 GB | `transformers_bnb` (4-bit) | code ready; **run 5.4/5.5 on hardware before trusting** |
| Radeon AI PRO R9700 | llama.cpp GGUF + `openai` client | "should work, prove it later" — [docs/backends.md](docs/backends.md) |
| Laptop, no GPU | `openai`/`service` remote | trace mode still works locally |

## Development

```bash
uv run pytest                 # full suite (CPU-only tests run everywhere)
uv run ruff check .
scripts/mlx_smoke.py IMAGE    # real MLX conversion (Mac)
```

Layout: `packages/core` (pipelines/engines), `packages/mcp-server`,
`packages/http-server`, `docs/`, `scripts/`. Adding an engine:
[docs/engines.md](docs/engines.md). Planning artifacts: `openspec/`.

Weights/code attribution: [NOTICE](NOTICE).
