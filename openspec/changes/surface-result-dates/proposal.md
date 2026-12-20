# Proposal

## Why

SearXNG (and, with other backends, Tavily/DDG-family responses) return per-result publication or page-age dates, but `web_search` discards them during mapping. For "latest news / recent changes / current price" style queries the calling agent has no freshness signal and often wastes extra `web_fetch` calls just to find dates.

## What Changes

- `web_search` results gain an optional `publishedAt` field (ISO-8601 date string when the backend supplied one), carried through result normalization and the cache.
- Each backend mapper passes through its native date field: SearXNG `publishedDate`, Tavily `published_date` (when present); other backends omit the field.
- Date values are best-effort normalized to ISO-8601; unparseable values are dropped rather than passed through as free text.

Additive change: existing fields are unchanged; cached pre-change entries simply lack the field.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: the `web_search` tool requirement now includes an optional per-result publication date. (Delta written against the in-flight `add-webtools-mcp` spec, same convention as `improve-web-fetch-and-result-hygiene`; this delta is based on that change's updated requirement text so it composes with it.)

## Impact

- Code: `src/types.ts` (`SearchResult` gains `publishedAt?`), `src/backends.ts` (searxng/tavily mappers), shared date-normalization helper, `test/backends.test.ts` + `test/tools.test.ts`.
- No new dependencies, no config changes, no cache schema change (payloads are JSON; old entries deserialize with the field absent).
