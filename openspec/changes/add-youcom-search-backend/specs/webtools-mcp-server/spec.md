# Spec Delta

## Purpose

Add a keyless You.com backend ahead of DuckDuckGo so the free end of the fallback chain is higher quality and less challenge-prone.

## MODIFIED Requirements

### Requirement: Search backend fallback chain
The search tool SHALL try configured backends in the order Tavily, Brave, SearXNG, You.com, DuckDuckGo, moving to the next backend when the current one is unconfigured, errors, or is rate-limited, and SHALL succeed if any backend returns results. The You.com backend requires no API key and SHALL always be present in the chain; any You.com request failure (including quota exhaustion) SHALL be treated as backend unavailability and fall through to DuckDuckGo. A successful-but-empty You.com response SHALL be reported as empty (falling through like any other backend). When the Brave backend is used, the request SHALL disable server-side HTML text decorations, SHALL include the web, discussions, and FAQ facets, and SHALL merge facet results so that organic web results always precede facet results and no single facet can consume more than half of the requested maximum result count.

#### Scenario: Paid backend down falls back to free
- **WHEN** Tavily and Brave are unavailable for a query
- **THEN** the server answers the query from SearXNG, You.com, or DuckDuckGo without surfacing the earlier failures as an error

#### Scenario: Rate-limited backend is skipped
- **WHEN** a backend responds with a rate-limit error
- **THEN** the server tries the next backend in the chain for that request

#### Scenario: You.com quota exhausted falls to DuckDuckGo
- **WHEN** You.com responds 402 (free-tier quota exhausted) for a query
- **THEN** the server answers the query from DuckDuckGo without surfacing the You.com failure as an error

#### Scenario: You.com results normalized like other backends
- **WHEN** You.com returns web and news entries for a query
- **THEN** each result carries title, URL, and plain-text snippet, with web results ordered before news results
