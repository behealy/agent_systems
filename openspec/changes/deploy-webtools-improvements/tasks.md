# Tasks

Prerequisite: the follow-up changes (`improve-web-fetch-and-result-hygiene`, `surface-result-dates`, `tune-brave-search-params`, `add-youcom-search-backend`, `add-fetch-token-estimate`, `handle-non-html-fetch-urls`) are implemented and their task lists complete.

## 1. Deploy

- [ ] 1.1 On the home server, set the provider env vars (`TAVILY_API_KEY`, `BRAVE_API_KEY`, optional `SEARXNG_BASE_URL`) and run `docker compose up -d --build` for `web-tools-server/`; verify `curl http://<home-server>.ts.net:8123/healthz` returns `{"ok":true}` from another machine on the tailnet.

## 2. End-to-end verification

- [ ] 2.1 From two different client machines call `web_search` with the same query; verify in `/stats` that the first is a miss and the second a hit for that client pair, and that `/stats` contains no API key values (only labels).
- [ ] 2.2 On a pi agent with delegation enabled, stop the server and confirm `web_search`/`web_fetch` still return results via local fail-open (no error surfaced to the model), then restart the server and confirm delegated results match the local result shapes (same fields; `servedBy: "web-tools-server"` on remote results).
- [ ] 2.3 Exercise final behavior: `web_fetch` an HTML page and confirm Markdown (headings/links/tables) with size metadata; `web_fetch` a PDF URL and confirm extracted text or a named-reason error; `web_search` with paid keys unset for one test client and confirm the chain falls through the keyless free backends cleanly to results; `web_search` with Brave forced (key present on this server) on a product/review query and confirm discussion/FAQ entries appear after web results with no HTML tags in snippets.

## 3. Close the queue

- [ ] 3.1 Archive `add-webtools-mcp` (syncs the base `webtools-mcp-server` / `web-tool-delegation` specs), then archive the implemented follow-up changes in dependency order; verify `openspec list` shows none of them outstanding and `openspec/specs/` contains the synced capabilities.
