# agent_systems

Monorepo with two unrelated self-hosted MCP services, each with its own
OpenSpec workspace. Work inside one project at a time; they share no code.

- `web-tools-server/` — Node 22 / TypeScript MCP server (web search + fetch, shared cache, per-client stats)
- `image-utils-mcp/` — Python uv workspace: image→SVG core + MCP (stdio) and HTTP servers
- `openspec/` (repo root) — OpenSpec workspace covering web-tools work (`webtools-mcp-server`, `web-tool-delegation` specs)
- `image-utils-mcp/openspec/` — separate OpenSpec workspace for the SVG toolkit. Run `openspec` commands from the project root that owns the change.
- `mypi/` is gitignored and absent from the tree; the pi client-side web-tools delegation extension lives in the separate `mypi` repo. Don't look for it here.

## web-tools-server (Node/TS)

- ESM + `module: NodeNext`: relative imports **must carry `.js` extensions**
  (`./tools.js`), even for `.ts` sources. tsc fails otherwise.
- Commands (from `web-tools-server/`):
  - `npm install` — setup
  - `npm test` — vitest suite; single file: `npx vitest run test/tools.test.ts`; single test: append `-t "test name"`
  - `npm run build` — `tsc` to `dist/`; doubles as the typecheck (no lint/formatter is configured)
  - `DATA_DIR=./data npm run dev` — tsx watch dev server
- Entrypoint `src/server.ts` (wires config → SQLite stores → `WebTools` → Express in `src/app.ts`). Endpoints: `POST /mcp` (stateless streamable HTTP), `GET /stats`, `GET /healthz`; default port 8123.
- Search is an ordered fallback chain (Tavily → Brave → SearXNG → DuckDuckGo, `buildChain` in `src/tools.ts`); backends without keys/config are skipped. DDG is keyless and always the last resort.
- Cache semantics: entries are **never deleted**. TTL only decides whether a fresh upstream call is attempted; expired entries stay available as stale fallback (also on fetch timeout/error).
- Hard invariant: provider API key **values** must never appear in tool results, errors, logs, or `/stats` — only labels like `hailey/tavily`. Per-client keys arrive via `x-tavily-api-key` / `x-brave-api-key` connection headers and must not leak into model context.
- No auth by design — trusted LAN/tailnet only; client ids are self-declared, for accounting only.
- Docker: `docker-compose.yml` at `web-tools-server/` root (image, port 8123, `./data` volume). The Dokku deploy-host work (`openspec/changes/add-dokku-deploy-host`) is still open — don't assume a deploy flow exists.

## image-utils-mcp (Python/uv)

- Requires Python >=3.12 via [uv](https://docs.astral.sh/uv/) — the system
  python here is older; always go through `uv`. No `.venv` until you run:
  `uv sync --all-packages` (add `--extra mlx` on Apple Silicon or `--extra cuda`
  on NVIDIA for model inference; `vtracer` trace mode needs nothing).
- Commands (from `image-utils-mcp/`):
  - `uv run pytest` — full suite; single test: `uv run pytest packages/core/tests/test_tools_trace.py::test_name`
  - `uv run ruff check .` — lint (line-length 100, config in root `pyproject.toml`)
- uv workspace packages: `packages/core` (`svg_core`: tools/engines/pipelines),
  `packages/mcp-server` (stdio server, console script `image-utils-mcp`),
  `packages/http-server` (`svg-http-server`). Engine kinds: `mlx`,
  `transformers_bnb`, `openai` (remote), `vtracer`.
- Model weights cache at `~/.cache/svg-mcp/` and env var `SVG_MCP_CACHE_DIR`
  keep the legacy `svg-mcp` name on purpose — do not rename.
- `svg-http-server` refuses to bind `0.0.0.0` unless an `api_key` is set in its TOML config.

## Workflow

Both projects are OpenSpec-driven: proposals/specs/tasks live in the owning
`openspec/` workspace; check `openspec/changes/` (root and/or image-utils-mcp)
for in-flight work before starting related changes.
