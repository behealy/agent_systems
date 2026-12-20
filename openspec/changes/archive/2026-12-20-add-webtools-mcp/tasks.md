# Tasks

## 1. Server scaffolding

- [x] 1.1 Create `web-tools-server/` in the monorepo as a Node 22 + TypeScript project skeleton (HTTP service, MCP streamable-HTTP wiring, config loading for provider keys, client-id handling, `./data` directory for SQLite) and verify it starts locally (`npm run dev`) and serves a health endpoint (e.g., `curl /healthz` returns 200)
- [x] 1.2 Add Dockerfile (multi-stage) and docker-compose.yml (env vars for provider keys, `./data` volume) and verify `docker compose up` serves the health endpoint and an MCP client can connect and list `web_search` and `web_fetch`

## 2. Search backend chain

- [x] 2.1 Implement backend adapters (Tavily, Brave, SearXNG, DuckDuckGo) normalizing all responses to {title, url, snippet} and verify per-backend unit tests with mocked HTTP responses pass
- [x] 2.2 Implement the ordered fallback chain with skip-on-unconfigured/error/rate-limit and verify tests cover: paid backend down falls back to free; all-fail returns a structured error
- [x] 2.3 Implement key resolution (per-connection `x-<provider>-api-key` header override, else server default, else skip backend) with key labels only in logs, and verify tests assert override precedence and that log output never contains key values

## 3. Fetch tool

- [x] 3.1 Implement HTML fetch with text extraction and max-length capping, returning a structured error for non-HTML resources, and verify tests covering HTML page, non-HTML resource, and truncation pass

## 4. Shared cache

- [x] 4.1 Implement the SQLite cache store (better-sqlite3; rows keyed by hash of tool + normalized args - URL tracking-param stripping; backend+query+maxResults for search - never by client or headers; insert timestamp drives TTL) with indefinite retention (no deletes/eviction), and verify unit tests cover hit, expiry, header-independence of the key, and that expired entries are never deleted (remain readable for stale-serving)
- [x] 4.2 Implement stale-serving (retain expired entries; serve labeled-stale on upstream failure) and verify tests cover fresh hit, stale fallback, and no-entry error paths
- [x] 4.3 Verify cache persistence across process restart in an integration test (write entry, restart store, hit without upstream call)
- [x] 4.4 Implement single-flight coalescing of concurrent identical misses and verify a test asserting one upstream call serves two concurrent requests

## 5. Usage accounting and stats

- [x] 5.1 Implement per-client counters (tool calls, cache hit/miss, key label used) attributed by self-declared client id and verify unit tests
- [x] 5.2 Implement the `/stats` JSON endpoint and verify with curl that per-client counts appear and no API key values are present in the response

## 6. Client-side delegation (pi)

- [x] 6.1 Add delegation configuration (enabled flag, server URL, client id, optional provider override headers) to the agent's web tools and verify config parsing tests pass
- [x] 6.2 Implement the MCP pass-through path mapping server results into the existing pi `web_search`/`web_fetch` result shapes and verify contract tests comparing delegated vs local result structures pass
- [x] 6.3 Implement fallback to local backends on transport failure with an indicator of which path served the call, and verify tests simulate an unreachable server and assert local results are returned
- [x] 6.4 Document deployment and client setup (server config, override headers, enabling delegation, reading `/stats`) in the server repo's README and verify the documented commands run as written

Deployment verification (formerly group 7) moved to the dedicated change `deploy-webtools-improvements`, which carries it out after the follow-up web-tools-server changes land.
