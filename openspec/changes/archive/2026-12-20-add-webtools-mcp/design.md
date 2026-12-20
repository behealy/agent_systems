# Design

## Context

Pi's built-in `web_search`/`web_fetch` already support multiple backends (Tavily, Brave, SearXNG, DuckDuckGo with free fallback), a ~1-week local cache, and stale-serving when a fresh call fails. All of that runs per-agent, per-process, with keys in each agent's environment. This change moves the same machinery behind one MCP service on a home server reachable over LAN/tailnet. See proposal.md for motivation.

Constraints:
- Network is trusted (LAN/tailnet only); no strong auth is required or wanted.
- Agents must keep working when the server is down or delegation is off.
- The pi-side wrapper must stay thin glue, so server results must match pi's existing tool result shapes.

## Goals / Non-Goals

**Goals:**
- One place to hold/rotate provider keys; zero-config clients.
- Cross-agent cache sharing so cache hits reduce key burn for everyone.
- Per-client usage visibility to decide when a client should get its own keys.
- Graceful degradation on both server (backend fallback) and client (local fallback) sides.

**Non-Goals:**
- Multi-tenant security, internet exposure, OAuth, or rate-limit enforcement (trusted network only).
- Quota enforcement or hard blocks on heavy clients - `/stats` is observational; acting on it is a human (or agent) decision.
- Replacing pi's local cache for the non-delegated path.
- Headless-browser / JS-rendered page fetching.

## Decisions

### D1: Server-held default keys + per-connection header override
Backends resolve a key per request: client override header (`x-tavily-api-key`, `x-brave-api-key`) if present, else server default, else skip to the next backend in the chain.
*Why not A (keys only in requests)?* Agents without keys would get nothing; centralizing existed to avoid per-agent key distribution.
*Why not tool-argument keys?* Headers live in the MCP connection config, so keys never enter the model's context or tool-call logs. The server never echoes key values anywhere; logs record key labels only (e.g., `hailey/tavily`).

### D2: Streamable HTTP MCP transport, plus a plain `/stats` REST endpoint
MCP streamable HTTP is the standard way pi-style clients connect and supports per-connection headers. `/stats` is deliberately plain HTTP (JSON) so it's curl-able and monitor-able without an MCP session.
*Alternative:* JSON-RPC-over-stdio behind a proxy - rejected; stdio is local-only and the whole point is network centralization.

### D3: Shared cache semantics ported from pi, with server upgrades
- Cache key: `tool + normalized arguments` only (fetch: normalized URL with tracking params stripped; search: backend, query, maxResults). Auth headers and client id MUST NOT enter the key, so the cache is shared across clients.
- TTL: default 7 days, configurable per tool (search TTL may be shortened operationally).
- Stale-serving: expired entries are kept, not evicted; on upstream failure an expired entry is returned labeled stale (same contract pi has today).
- Storage: SQLite single file (never deletes rows; `insert_ts` drives freshness, no access-time tracking needed without eviction). Disk-backed store with indefinite retention - entries are never evicted; TTL decides freshness, stale-serving decides continued usefulness. Restarts therefore never re-burn cached provider quota, and the stale-fallback corpus only grows. Backup = copy one file.
*New vs pi:* single-flight - concurrent identical misses are coalesced into one upstream call (a problem that only exists once the cache is shared).
*Accepted quirk:* responses made under a higher-tier client key can be cached and served to others; considered acceptable on a home network.

### D4: Backend fallback chain stays server-side
Order Tavily -> Brave -> SearXNG -> DuckDuckGo, skipping unconfigured/erroring/rate-limited backends. Kept as simple ordered config rather than a pluggable-per-request system; the chain can be extended later without changing the contract.

### D5: Client identity is self-declared
Clients send a `client_id` (config value or derived from the MCP session) used only for usage attribution counters. No authentication, per the trusted-network constraint.

### D6: Delegation is a thin client-side wrapper with local fallback
When configured, pi's web tools call the MCP server first and map responses into the exact existing result shapes. On transport failure they fall back to the current local path unchanged; on success, local search/fetch backends for those tools are bypassed. Per-provider override headers go in the MCP connection config.
*Alternative considered:* disabling local backends entirely when MCP is configured - rejected so agents without the server (or during outages) still work.

### D7: Stack and deployment - TypeScript/Node in a Docker container
The service lives in its own folder, `web-tools-server/`, inside the home-automation monorepo (this repo), which will also consolidate other home systems later.
- **Language/runtime:** Node 22 + TypeScript, official `@modelcontextprotocol/sdk` (streamable-HTTP server built in). Chosen over Python (FastMCP) and Go because pi and the client-side delegation wrapper are TS, letting server and wrapper share one result-shape types module - the contract in the *Result-shape compatibility* requirement stays honest when both sides import the same definitions.
- **Storage:** SQLite via `better-sqlite3` (sync, zero-ops) for cache rows and per-client counters.
- **Packaging:** Dockerfile (multi-stage build) + `docker-compose.yml` on the home server; provider default keys passed as env vars; one volume (e.g., `./data/`) holds the SQLite files so cache and counters survive rebuilds.
- **Networking:** container port bound on the host, reached over LAN/tailnet at `http://<host>:<port>/mcp` and `/stats`; the host's existing tailnet membership provides the tailnet address - Tailscale-in-container not required.
*Alternative considered:* bare node + systemd - simpler, but Docker matches the rest of the home server's operations and makes the volume/env boundaries explicit.

## Risks / Trade-offs

- [Shared cache serves stale-but-labeled or tier-mismatched content across clients] → stale labels are explicit; tier quirk accepted on home network; `maxResults` in search cache key limits mismatch.
- [Self-declared `client_id` means stats are only as honest as the client] → acceptable: stats drive a human decision, not enforcement.
- [Server becomes a single point of failure for web access] → client-side local fallback keeps every agent functional, degraded to local keys/cache.
- [Server cache grows unbounded (disk/privacy accumulation)] → accepted deliberately: home-scale volume is a few GB over years; operator can delete the cache directory manually if ever needed; deployment stays on private network, no external exposure.
- [Header-based key override could leak via request logging] → middleware must strip `x-*-api-key` headers before logging; add a test asserting this.
- [Pi result-shape drift as pi's built-in tools evolve] → keep the wrapper mapping minimal and pin behavior with contract tests mirroring pi's current output schema.

## Migration Plan

1. Build the image and deploy `web-tools-server/` on the home server via docker compose (provider keys in env, `./data` volume for SQLite); verify tools + `/stats` directly (MCP client, curl).
2. Enable delegation on one agent (this machine) with local fallback active; compare delegated vs local results.
3. Roll delegation out to other agents (Hailey) with their own `client_id`; watch `/stats` to decide per-client key needs.
4. Rollback = flip delegation off in agent config; nothing else depends on the server being up. The container can be stopped with zero client-side consequence.

## Open Questions

- Exact tracking-parameter strip list for URL normalization (start with common utm*/fbclid*, refine empirically).
- Whether search TTL should be shorter than 7 days in practice (tunable at runtime, default 7d).
