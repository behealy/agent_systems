# Proposal

## Why

The server's `web_fetch` currently reads entire response bodies with no timeout and no size cap (a hung upstream stalls the singleflight key for every waiter; a huge page is fully buffered), and its regex-based HTML-to-text flattening destroys structure that agents rely on (tables, lists, links, headings, code blocks). Search results also pass through unbounded snippets and duplicate/URL-less rows from some backends (Tavily in particular returns whole-page excerpts). These are the highest-leverage output-quality and robustness fixes identified when comparing against AnythingLLM's web tooling.

## What Changes

- `web_fetch` upstream requests get a hard wall-clock timeout (30s default, configurable) and a streamed response-size cap (10 MB default): `Content-Length` is rejected upfront and the body byte count is enforced while streaming, aborting mid-read when exceeded.
- HTML extraction is replaced by an HTML-to-Markdown conversion: junk elements removed (`nav`, `footer`, `header`, `aside`, `iframe`, `svg`, `script`, `style`, `noscript`, `[aria-hidden="true"]`, `[hidden]`, `style*="display:none"`), relative links resolved against the page URL, GFM tables preserved, code blocks preserved as fences, links kept as `[text](url)`, tracking/badge images and very long (>200 char) URLs stripped.
- The fetch content-type guard is anchored (exact MIME after parameter stripping) and explicitly refuses JavaScript types so a page cannot place raw source code into agent context.
- Search result hygiene applied uniformly across all backends: snippets whitespace-collapsed and capped (~500 chars), results with an empty/invalid URL dropped, and results deduplicated by normalized URL within a response.

No breaking changes to tool names or required inputs; `web_fetch` output `content` becomes Markdown instead of flattened text (additive in quality terms, but clients diffing exact text will notice).

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: `web_fetch` gains bounded-time/bounded-size fetching, Markdown-preserving extraction, and a stricter content-type guard; `web_search` results gain snippet bounds and URL-based dedupe/drop rules. (Delta written against the requirements defined by the in-flight `add-webtools-mcp` change, which has not been archived/synced to `openspec/specs/` yet.)

## Impact

- Code: `web-tools-server/src/tools.ts` (fetch path, result normalization), `src/backends.ts` (per-backend result shaping), `src/config.ts` (new env vars for timeout/size caps), `src/normalize.ts` (reuse URL normalization for dedupe).
- New dependencies: `turndown` and `node-html-parser` (both small, pure JS; no native modules, Docker image unaffected).
- Tests: `test/tools.test.ts` and `test/backends.test.ts` gain fixtures for timeout, oversize, Markdown conversion, and hygiene cases.
- Cache: cached payloads written before deployment remain plain text; entries are never evicted, so old-style content may be served until refreshed - acceptable and labeled via existing `cached`/`stale` flags.
