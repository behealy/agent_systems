# Proposal

## Why

Our Brave call requests the default web-only result set with HTML text decorations on, so snippets arrive wrapped in `<b>` tags (relying on `clean()` to strip them) and we miss the discussion/FAQ/news facets Brave offers cheaply. AnythingLLM queries Brave with `result_filter=web,discussions,faq,news,summarizer&text_decorations=false` and gets cleaner, richer responses per call.

## What Changes

- Add `result_filter=web,discussions,faq,news` and `text_decorations=false` query parameters to the Brave search request (the `summarizer` facet is deliberately not requested - it returns AI summaries we don't surface).
- Map the additional `discussions` and `faq` facets into normal results (title, URL, snippet) alongside `web` results, with a per-facet cap so a single facet cannot crowd out web results; FAQ answers may carry no URL and are dropped by the existing hygiene rules.
- No changes to tool inputs or the result shape.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: the `web_search` tool's Brave backend now returns decorated-free plain-text snippets from multiple Brave facets. (Delta based on the `improve-web-fetch-and-result-hygiene` requirement text; composes with it.)

## Impact

- Code: `src/backends.ts` `braveSearch` only.
- Tests: `test/backends.test.ts` fixture updates.
- Cost: same single API call; discussions/FAQ facets come free on Brave's web search endpoint. Cache entries are unaffected (new fetches just store better snippets).
