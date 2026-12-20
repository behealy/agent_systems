# web-tools-server

Centralized web search + web fetch as an MCP server for your home LAN/tailnet.
Holds provider API keys in one place, shares one result cache across all agents,
and tracks per-client usage so you can see who is burning quota.

```
[pi agents] --MCP /mcp--> [web-tools-server] --> Tavily > Brave > SearXNG > You.com > DuckDuckGo
             --GET /stats------------------------> per-client usage counters
```

## Run it (Docker)

`docker-compose.yml` reads provider defaults from the environment:

```bash
cd web-tools-server
export TAVILY_API_KEY=...      # optional; server default key
export BRAVE_API_KEY=...       # optional; server default key
export SEARXNG_BASE_URL=...    # optional; enables the searxng backend
docker compose up -d
curl -s http://localhost:8123/healthz   # {"ok":true}
```

Config (env vars):

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `8123` | HTTP/MCP port |
| `DATA_DIR` | `/data` (compose: `./data`) | SQLite files location (volume) |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | unset | Server default provider keys |
| `SEARXNG_BASE_URL` | unset | Enables SearXNG backend |
| `SEARCH_TTL_MS` / `FETCH_TTL_MS` | `604800000` (7d) | Freshness TTL. **Entries are never deleted** - TTL only decides whether a fresh upstream call is attempted; expired entries remain available as stale fallback |
| `FETCH_TIMEOUT_MS` | `30000` | Upstream fetch timeout; slow pages are aborted and fall back to stale cache if one exists |
| `FETCH_MAX_BYTES` | `10485760` (10 MiB) | Max upstream fetch body size (checked against `Content-Length` and enforced while streaming) |
| `PDF_PARSE_TIMEOUT_MS` | `15000` | Max time for PDF text-layer extraction before a `timeout` error |
| `SEARCH_SNIPPET_MAX_CHARS` | `500` | Search snippets are whitespace-collapsed and truncated to this length; entries with bad/duplicate URLs are dropped |

Endpoints: `POST /mcp` (MCP streamable HTTP, stateless), `GET /stats`, `GET /healthz`.

Security model: trusted LAN/tailnet only - no auth. Client ids are
self-declared and used for accounting, never as identities. The server never
echoes API key values in tool results, errors, logs, or `/stats` (labels like
`hailey/tavily` only).

## Connect an agent (pi)

Delegation lives in the `web-tools` extension of the `mypi` package (now in
this monorepo at `mypi/extensions/web-tools`). Enable it in
`~/.pi/agent/settings.json` (or project `.pi/settings.json`):

```json
{
  "webSearch": {
    "delegate": {
      "url": "http://<home-server>.ts.net:8123",
      "clientId": "hailey",
      "tavilyApiKey": "...",
      "timeoutMs": 20000
    }
  }
}
```

- `url` — base URL or full `/mcp` URL (trailing `/mcp` is appended if absent).
  Quick test without touching settings: `export WEBTOOLS_MCP_URL=http://host:8123`
- `clientId` — name used in `/stats` (default `"default"`).
- `tavilyApiKey` / `braveApiKey` — **optional** per-client provider keys.
  Sent as `x-tavily-api-key` / `x-brave-api-key` connection headers; they never
  enter model context, tool args, or results. Omit them to use the server's
  default keys.
- Delegation is fail-open: if the server is unreachable or the remote call
  errors, the call runs on the agent's local backends + local cache unchanged.
  Results served remotely say so (`servedBy: "web-tools-server"`).

## Result cache

`web_fetch` accepts `forceRefresh: true` for agents that know a page changed:
instead of waiting out the TTL, the server revalidates the stored document
with its saved `ETag`/`Last-Modified`. A `304` refreshes stored timestamps and
serves the cache with no body transfer; a `200` replaces the stored raw
document and re-derives every cached shape of that URL. A stricter origin
`Cache-Control: max-age` than `FETCH_TTL_MS` shortens freshness for affected
rows (it can never extend it). Ordinary requests never revalidate.

Results are cached in SQLite under `DATA_DIR/cache.db` in two tiers:
converted outputs keyed by request shape (`url` + `maxLength`), and the raw
body of every successfully fetched readable document (HTML, plain text, XML,
JSON) keyed by normalized URL. The raw tier lets any new request shape be
re-derived offline — no upstream call — and lets a request whose shape was
never seen succeed even while upstream is down.
PDFs are cached as extracted text only; their raw bytes are never stored.

Retention is unbounded: nothing is ever deleted automatically, TTL only marks
entries stale for fallback. Disk is reclaimed by operator action only:

```bash
# run inside the container (no HTTP admin surface on purpose - the server
# listens unauthenticated on the LAN; the CLI requires container shell access)
docker exec -it <container> sh -c 'cd /app && npm run cache -- stats'
docker exec -it <container> sh -c 'cd /app && npm run cache -- purge raw --older-than 60 --dry-run'
docker exec -it <container> sh -c 'cd /app && npm run cache -- purge raw --older-than 60'
```

`purge raw` frees the most disk and never breaks serving: derived rows stay and
keep answering cached shapes; only brand-new shapes of purged URLs re-download.
`purge derived` (e.g. after deploying a converter improvement) frees little but
is safe: the next request re-derives from stored raw with no network. Both
tiers accept `--older-than <days>`, `--larger-than <bytes>`, `--limit <n>`
(oldest first), `--all`, and `--dry-run`; an unfiltered purge is refused.

## Reading usage stats

```bash
curl -s http://<home-server>:8123/stats | python3 -m json.tool
```

Per client and tool: `calls`, `hits` (fresh cache hits), `misses`,
`staleServed`, `errors`, `keyLabels` (which keys that client used), `lastSeen`.
When a client's `calls` grow heavy and its `hits` are low, that client is a
good candidate for getting its own provider keys (add `tavilyApiKey` to its
`delegate` config).

## Development

```bash
npm install
npm test          # 32 vitest tests (unit + mocked-HTTP + HTTP surface)
npm run build
DATA_DIR=./data npm run dev
```

Design and requirements live in `../openspec/changes/add-webtools-mcp/`.

Inspect cache growth on the host:

```bash
sqlite3 data/cache.db "SELECT (SELECT COUNT(*) FROM documents) AS raw_docs,
  (SELECT COUNT(*) FROM cache) AS derived_rows,
  ROUND((SELECT SUM(LENGTH(raw)) FROM documents)/1048576.0, 1) AS raw_mb,"
  "ROUND((SELECT SUM(LENGTH(payload)) FROM cache)/1048576.0, 1) AS derived_mb;"
```
