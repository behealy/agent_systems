# Proposal

## Why

Our fallback chain's last resort is DuckDuckGo's HTML endpoint, which frequently serves JS challenges/429s to datacenter traffic and is our lowest-quality backend. You.com offers a keyless free tier (`api.you.com/v1/agents/search`, ~100 queries/day per IP) returning clean JSON with titles, URLs, snippets, descriptions, and page ages - a materially better backend than DDG that costs nothing and needs no key. AnythingLLM uses it as their default provider, falling back to DDG on any failure.

## What Changes

- New search backend `youcom` calling `GET https://api.you.com/v1/agents/search?query=...&count=N` with no API key, `Accept-Encoding: identity` (their endpoint can advertise gzip with bytes Node's decoder rejects), and a `X-Client-Info` header.
- Inserted into the fallback chain between SearXNG and DuckDuckGo: Tavily → Brave → SearXNG → You.com → DuckDuckGo. It is always "configured" (no key needed).
- Maps both `results.web` and `results.news` entries to `SearchResult` (news entries appended after web ones), joining snippet arrays and keeping the description only when it adds information not in the snippets.
- On any request failure (including 402 quota-exhausted), the backend is treated as unavailable and the chain falls through to DuckDuckGo exactly like other backends.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: the search fallback-chain requirement gains the You.com backend and its ordering. (Delta based on the `tune-brave-search-params`/`improve-web-fetch-and-result-hygiene` requirement text; composes with them.)

## Impact

- Code: `src/backends.ts` (new `youcomSearch`), `src/tools.ts` `buildChain` (one new entry before duckduckgo), `src/types.ts` (`ProviderName` union gains `"youcom"`), README chain diagram.
- No new dependencies, no keys, no config. Stats/keyLabels pick up the new backend automatically (`keyLabel` absent = keyless).
- Risk: the keyless tier is undocumented-rate-limited per IP; mitigated by the existing 7-day search cache (repeat queries never hit it) and clean fallthrough to DDG.
