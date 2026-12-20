# Tasks

## 1. Fetch bounds (timeout + streamed size cap)

- [x] 1.1 Add `fetchTimeoutMs` (default 30000, env `FETCH_TIMEOUT_MS`) and `fetchMaxBytes` (default 10485760, env `FETCH_MAX_BYTES`) to `src/config.ts` `loadConfig`, following the existing `num()` pattern, and add both rows to the README env table.
- [x] 1.2 In `src/tools.ts` `fetchPage`, pass `signal: AbortSignal.timeout(cfg.fetchTimeoutMs)` to the upstream fetch, reject responses whose `Content-Length` exceeds `cfg.fetchMaxBytes`, and replace `res.text()` with a chunk-counting stream read that aborts and returns the structured error `page exceeds maximum size` when exceeded. Verify: unit tests with a fake `fetchImpl` that (a) never settles but honors abort, (b) reports a large `Content-Length`, (c) streams bytes past the cap without a `Content-Length`; existing stale-fallback test still passes.

## 2. Strict content-type guard

- [x] 2.1 Add a `parseMediaType(contentType)` helper (strip parameters, lowercase) and an anchored readable-type check in the fetch path that accepts `text/html`, `application/xhtml+xml`, `text/plain`, `text/xml`/`application/xml`/`+xml`, `application/json`/`+json`, and refuses JavaScript types (`text/javascript`, `application/javascript`, `application/x-javascript`, `text/ecmascript`, `application/ecmascript`) and everything else. Verify: table-driven unit test covering each accepted/refused type, including the previous false-positive `text/html-x`.

## 3. Markdown extraction

- [ ] 3.1 Add `node-html-parser` dependency and create `src/markdown.ts` exporting `htmlToMarkdown(html, baseUrl)`: pre-clean (remove `script, style, noscript, nav, footer, header, aside, iframe, svg, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true], [hidden]`, and elements with inline `display:none`/`visibility:hidden`), resolve `a href`/`img src` against `baseUrl`, drop known badge/tracking image hosts (camo.githubusercontent.com, shields.io, img.shields.io, badge.fury.io, badges.gitter.im, coveralls.io/repos, travis-ci.org/repos, avatars.githubusercontent.com), then run Turndown (`headingStyle: atx`, `codeBlockStyle: fenced`, bullet `-`) with a compact `[text](url)` link rule and GFM table rule, then post-strip markdown links/images whose URL is 200+ chars (keep link text) and collapse 4+ newlines.
- [ ] 3.2 Implement a GFM table rule for Turndown (header row detection, pipe escaping, colspan/rowspan rendered by repeating cells with a grid budget). Verify: fixture-based tests in `test/markdown.test.ts` over saved HTML snippets (simple table, table with pipes in cells, nested list + code fence, nav/footer junk, relative links) asserting expected Markdown.
- [ ] 3.3 Wire `htmlToMarkdown` into `fetchPage` (use `res.url || url` as base URL), keeping the existing regex `htmlToText` as a try/catch fallback if conversion throws. Verify: `web_fetch` tool test returns Markdown containing `[link text](https://...)` and ATX headings for a fixture page; conversion-throwing fixture falls back to plain text without error.

## 4. Search result hygiene

- [ ] 4.1 Add `searchSnippetMaxChars` (default 500, env `SEARCH_SNIPPET_MAX_CHARS`) to config + README, and implement `sanitizeResults(results, maxChars)` (drop non-http(s)/unparseable URLs, dedupe by `normalizeUrl(url)` keeping first, collapse snippet whitespace and truncate to `maxChars`) applied in `WebTools.search` to the winning backend's results before caching, with a per-backend post-sanitize empty check so an all-junk backend result set still falls through to the next backend. Verify: unit tests for drop/dedupe/truncate rules, and a chain test where Tavily returns only URL-less rows and Brave's results are served.

## 5. Integration check

- [ ] 5.1 Run the full suite (`npm test`) plus a live smoke against the dev server (`npm run dev`, then two MCP calls: `web_search` and `web_fetch` on a real page) confirming: results have bounded snippets and unique URLs; fetch output is Markdown; `/stats` unaffected.
