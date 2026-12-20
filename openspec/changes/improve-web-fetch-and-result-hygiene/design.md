# Design

## Context

See proposal.md - Why. Current state: `WebTools.fetchPage` (src/tools.ts) calls `fetchImpl` with no signal, reads the whole body via `res.text()`, and reduces HTML with the regex `htmlToText`. Search results from each backend in src/backends.ts are `clean()`ed (tag strip + entity decode + whitespace collapse) but not length-bounded or deduplicated. `turndown@7.2.5` is already a declared dependency but no code imports it. Config is flat env-var loading in src/config.ts. Cache payloads are JSON blobs in SQLite keyed by tool+args; entries are never evicted.

Reference implementation studied: AnythingLLM `collector/processLink/convert/generic.js` (timeout, streamed size cap, content-type regex), `collector/processLink/helpers/htmlToMarkdown.js` (junk selectors, turndown rules), and per-provider snippet caps in `server/utils/agents/aibitat/plugins/web-browsing.js`.

## Goals / Non-Goals

- Goals: bounded fetch (time + bytes), structure-preserving extraction, uniform search-result hygiene independent of which backend answered.
- Non-Goals: JS-rendered pages (no headless browser), PDF/other document extraction (separate change `handle-non-html-fetch-urls`), crawl tooling, changing cache schema or TTL semantics.

## Decisions

1. **Timeout + size cap via `AbortSignal` and chunk counting.** Wrap the fetch in `AbortSignal.timeout(cfg.fetchTimeoutMs)` (default 30 000). Reject when `Content-Length` header exceeds `cfg.fetchMaxBytes` (default 10 MiB); then read `res.body` as a stream, summing chunk bytes and aborting when over. Chosen over `res.arrayBuffer()` because the cap must hold against lying/absent `Content-Length`. Alternative considered: `got`/axios with built-in limits - rejected, adds a heavy dep for one call site.
2. **Markdown via `turndown` + `node-html-parser`, ported from AnythingLLM's helper.** Pre-clean with `node-html-parser` (junk selectors, hidden-style removal, relative-URL resolution, badge-image removal), then Turndown with `headingStyle: atx`, `codeBlockStyle: fenced`, a compact-links rule, and a table rule (GFM pipe tables). Post-pass strips links/images whose URL exceeds 200 chars and collapses 4+ newlines. Chosen over `cheerio`: smaller, faster, and the DOM API surface needed here is small. `node-html-parser` is added as the one new runtime dependency.
3. **Content-type guard: parse, then anchored match.** Reuse AnythingLLM's approach: strip parameters (`split(";")[0]`), lowercase, then match `^text/(?!(x-)?(java|ecma)script$)` OR `[+/](x?html|xml|json)$` OR exactly `text/plain`. This fixes today's unanchored regex (`text/html-x` currently passes) and explicitly refuses script types.
4. **Hygiene applied centrally, not per backend.** A single `sanitizeResults(results, maxSnippetChars)` in src/tools.ts (or backends.ts export) runs on whichever backend's results win, before caching: collapse whitespace, truncate snippet to `cfg.searchSnippetMaxChars` (default 500), drop entries whose `url` fails `new URL()` or is not http(s), dedupe by `normalizeUrl(url)` keeping the first. Central placement means future backends inherit the guarantee and cached payloads stay uniform. Alternative: per-backend normalization - rejected as duplicative and easier to forget for new backends.
5. **New config keys follow existing pattern**: `FETCH_TIMEOUT_MS`, `FETCH_MAX_BYTES`, `SEARCH_SNIPPET_MAX_CHARS` via `num()` in loadConfig; documented in README's env table.
6. **Old cache entries stay valid.** No cache version bump: `FetchPayload` shape is unchanged (only `content` gets Markdown). Entries written pre-deploy are plain text and may be served until TTL expiry; the existing `cached` flag tells clients it is not freshly derived. Accepted trade-off over bumping (which would require a keyed migration on a never-evict store).

## Risks / Trade-offs

- [Turndown on malformed real-world HTML can throw or produce noise] → Wrap conversion in try/catch and fall back to the existing regex `htmlToText`; keep the old function as the documented fallback path.
- [Junk-selector removal can delete actual content on sites that misuse `header`/`aside`] → Only removes top-level landmarks and hidden elements; content fidelity verified against a fixture set of real pages (blog, docs site, GitHub repo page) in tests.
- [30s timeout may abort genuinely slow-but-OK pages more often than "never abort"] → Timeout is configurable; stale-cache fallback still serves previously fetched copies.
- [500-char snippet cap loses detail agents might want] → Only affects cached/returned snippet text from backends that dump full pages (Tavily); the page itself remains fetchable via `web_fetch`.

## Migration Plan

Deploy, no data migration. Rollback = previous image; new config vars have defaults, cache entries written by the new code remain readable by the old code (same payload shape).

## Open Questions

(None)
