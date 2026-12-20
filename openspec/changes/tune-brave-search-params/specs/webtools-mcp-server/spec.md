# Spec Delta

## Purpose

Improve the quality and breadth of Brave-backend search results without extra API cost.

## MODIFIED Requirements

### Requirement: Search backend fallback chain
The search tool SHALL try configured backends in the order Tavily, Brave, SearXNG, DuckDuckGo, moving to the next backend when the current one is unconfigured, errors, or is rate-limited, and SHALL succeed if any backend returns results. When the Brave backend is used, the request SHALL disable server-side HTML text decorations, SHALL include the web, discussions, and FAQ facets, and SHALL merge facet results so that organic web results always precede facet results and no single facet can consume more than half of the requested maximum result count.

#### Scenario: Paid backend down falls back to free
- **WHEN** Tavily and Brave are unavailable for a query
- **THEN** the server answers the query from SearXNG or DuckDuckGo without surfacing the earlier failures as an error

#### Scenario: Rate-limited backend is skipped
- **WHEN** a backend responds with a rate-limit error
- **THEN** the server tries the next backend in the chain for that request

#### Scenario: Brave snippets contain no markup
- **WHEN** Brave returns results for a query
- **THEN** titles and snippets contain no `<b>` or other HTML decoration because decorations were disabled in the request

#### Scenario: Brave facet results augment web results
- **WHEN** Brave returns 5 web results plus discussion and FAQ results for a query with maxResults 10
- **THEN** the backend's results list the 5 web results first, followed by at most 2 discussion results and at most 2 FAQ results
