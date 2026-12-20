# Tasks

## 1. Brave request and mapping

- [x] 1.1 In `src/backends.ts` `braveSearch`, append `result_filter=web%2Cdiscussions%2Cfaq` and `text_decorations=false` to the request URL (use `URLSearchParams` encoding). Verify: test asserting the outgoing request URL contains both params for a sample query.
- [x] 1.2 Extend the mapper to read `data.discussions?.pages` and `data.faq?.mapped?.questions.flatMap(q => q.top_vote?.answers)` (defensively, any shape may be absent), converting each to `SearchResult` (discussions: title/url/excerpt; FAQ: title/question-url/answer text), ordered web-first, with each facet capped at `Math.floor(maxResults / 2)` items and the total capped at `maxResults`. Verify: fixture test with all three facets populated asserting order, per-facet cap, and total cap; fixture test with only `web` present asserting unchanged behavior.

## 2. Verification

- [x] 2.1 Run `npm test` (done: 73/73). Then a live smoke against the dev server calling `web_search` with Brave forced on a product/review query, confirming results include discussion/FAQ entries and no HTML tags in snippets. NOTE (implementation time): no Brave key exists on the dev machine; the Brave-forced live leg is moved to `deploy-webtools-improvements` (runs on the home server where `BRAVE_API_KEY` lives). Local leg: keyless smoke confirms the unchanged chain still answers and snippets are tag-free.
