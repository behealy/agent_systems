# Design

## Context

`fetchPage` currently: upstream GET → stream-capped read → convert → truncate → one `cache` row keyed `(tool, sha256(url, maxLength))` holding the truncated converted text. Raw bytes are dropped in-request. `CacheStore` is a deliberately dumb never-evict KV (`src/cache.ts`); freshness/stale orchestration lives in `WebTools`. Single-flight already coalesces identical in-flight keys.

## Goals / Non-Goals

- Goals: origin touched once per URL per TTL regardless of `maxLength` variation; stale answers available at any requested shape when raw exists; a durable path to whole-cache re-conversion.
- Non-Goals: storing raw for PDFs or any non-page body; automatic eviction; HTTP revalidation/`forceRefresh` (separate change `add-agent-directed-refresh`); admin purge (separate change `add-cache-admin-purge`); changing search caching.

## Decisions

1. **Schema: one new table, existing table untouched in shape.** Same SQLite file: `documents(tool, url_key, raw, media_type, final_url, fetched_ts)` with `PRIMARY KEY(tool, url_key)`, where `url_key = normalizeUrl(url)`. Derived rows keep their exact current `(tool, key)` rows. Reason: legacy derived entries stay readable with zero migration, and a documents row is additive metadata.
2. **One size threshold.** Raw is stored whenever an HTML-family fetch succeeds; its size is already bounded by `FETCH_MAX_BYTES` because oversize fetches are rejected before any cache write. A second `CACHE_RAW_MAX_BYTES` knob was considered and rejected: fetch appetite and raw retention stay coupled, made safe by manual admin purge (follow-up change) as the only corrective. Partial raw bodies MUST NOT be stored — a truncated HTML slice is a corrupt document that would silently poison re-derivation.
3. **Re-derivation is a normal code path, not a cache "hit".** When the derived row misses but `documents` hits: run the same conversion (`htmlToMarkdown` from stored raw with `baseUrl = final_url`, with the same `htmlToText` fallback), truncate to requested `maxLength`, upsert the derived row, serve with `servedBy: "derived"`-style stats (`derived` counted as a miss against upstream but flagged distinctly so `/stats` keeps meaning "network saved"). Single-flight wraps it so concurrent new-shape requests convert once.
4. **Stale path prefers re-derivation.** Upstream failure + expired document + raw present → convert stored raw at the requested shape, `stale: true`, `cached: true`. No raw (legacy entry or PDF) → existing frozen-snapshot stale behavior, unchanged.
5. **PDFs excluded from raw.** PDF text is the expensive, useful artifact; raw PDF bytes are 10–500× larger and their never-delete cost was explicitly declined. PDF rows never create `documents` entries.
6. **No converter version stamping.** Derived rows do not record which converter produced them. The purge-derived lever (next change) covers refresh; a version key would fragment every derived key space immediately for a benefit nothing consumes yet.

## Risks / Trade-offs

- [Disk grows by raw size per URL forever] → Bounded per-entry by `FETCH_MAX_BYTES`; aggregate growth is the accepted coupling, corrected manually by `add-cache-admin-purge`; README tells operators how to inspect size.
- [Re-derivation CPU in the request path (Turndown is synchronous)] → same cost as any conversion already paid per request, and only on derived-miss; single-flight prevents storms.
- [Serving stale from raw re-derives text that differs slightly from what the original request saw (converter drift over time)] → acceptable; `stale: true` already warns content is not fresh.

## Migration Plan

Deploy; no data migration. Legacy derived rows serve as-is (no documents row → behave exactly as today). First successful fetch of any URL after deploy begins populating raw for it. Rollback = previous image; the extra `documents` table is simply ignored by old code.

## Open Questions

(None)
