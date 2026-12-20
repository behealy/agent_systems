# Proposal

## Why

Each agent run currently does its own web search/fetch with locally held API keys and a per-process cache, so provider keys must be distributed to every agent and identical queries/fetches burn quota once per agent. Centralizing web tools on a home-server MCP service gives one place to hold and rotate keys, one shared cache that all agents warm for each other, and per-client usage accounting that tells us when an agent (e.g., Hailey) should get its own provider keys.

## What Changes

- New standalone MCP server (webtools) hosted on a home server, reachable over LAN/tailnet, exposing `web_search` and `web_fetch` tools over streamable HTTP.
- Server-held default API keys for search providers (Tavily, Brave, etc.); per-request override via connection headers (`x-tavily-api-key`, `x-brave-api-key`, ...).
- Server-side result caching mirroring the pi extension's semantics: ~1-week TTL, serve-stale-on-failure with stale labeling, disk-backed with indefinite retention (no eviction); plus single-flight coalescing of concurrent identical misses.
- Backend fallback chain for search (Tavily -> Brave -> SearXNG -> DuckDuckGo) with free fallbacks preserved.
- Per-client usage accounting keyed by a `client_id`, exposed via a `/stats` HTTP endpoint.
- Pi-side pass-through: pi's existing `web_search`/`web_fetch` delegate to the MCP server when configured to do so, trying the MCP first and falling back to local backends/keys when it is unavailable, preserving pi's current result shapes and stale-fallback behavior.

## Capabilities

### New Capabilities

- `webtools-mcp-server`: The centralized MCP service - search and fetch tools, provider key resolution (server defaults plus header overrides), shared caching with stale-serving, backend fallback chain, and per-client usage stats.
- `web-tool-delegation`: Client-side behavior for agents built on pi - configuration that routes the built-in web search/fetch tools through the webtools MCP server, with graceful fallback to local operation when the server is unreachable or unconfigured.

### Modified Capabilities

(none - no existing specs in this project)

## Impact

- New service repo/directory for the webtools MCP server (HTTP + MCP transport, cache store, config for keys/backends).
- Pi configuration/extension glue for pass-through mode of `web_search`/`web_fetch`.
- Provider quota model changes: usage attributed per `client_id` on the server; optional per-client keys via headers.
- No breaking changes for agents that do not enable delegation - they keep using local keys and local caching.
