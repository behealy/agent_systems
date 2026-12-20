# Spec Delta

## Purpose

Expose backend-supplied publication dates in `web_search` results so calling agents can judge freshness without extra fetches.

## MODIFIED Requirements

### Requirement: MCP web search tool
The server SHALL expose an MCP `web_search` tool that accepts a query and an optional maximum-results parameter and returns structured search results (title, URL, and snippet for each result). When a backend supplies a publication or page-age date for a result, the server SHALL include it as an optional `publishedAt` field normalized to an ISO-8601 date string; date values that cannot be parsed MUST be omitted rather than passed through. Results without a backend-supplied date SHALL have no `publishedAt` field.

Returned results MUST be hygienic: snippets MUST be plain text with collapsed whitespace and bounded in length (truncated with the truncation evident, not ellipsis-hidden), and results with a missing or non-HTTP(S) URL MUST be dropped. Results MUST be deduplicated by URL so the same page appears at most once per response.

#### Scenario: Search returns results
- **WHEN** a client calls `web_search` with a query
- **THEN** the server returns a list of results each containing title, URL, and snippet

#### Scenario: Backend date surfaced
- **WHEN** a SearXNG result carries `publishedDate` `2026-07-01`
- **THEN** the returned result for that page includes `publishedAt` with an ISO-8601 value for that date

#### Scenario: Unparseable date dropped
- **WHEN** a backend supplies a date-like field whose value cannot be parsed as a date
- **THEN** the returned result omits `publishedAt` and the result itself is still returned

#### Scenario: Oversized snippet is bounded
- **WHEN** a backend returns a result whose snippet is a multi-thousand-character page excerpt
- **THEN** the returned snippet is collapsed to plain text and truncated to the configured bound while the title and URL remain intact

#### Scenario: Duplicate and URL-less results removed
- **WHEN** a backend returns two results with the same destination URL and one result with no URL
- **THEN** the response contains that URL at most once and omits the URL-less result

#### Scenario: All backends fail
- **WHEN** every configured search backend fails for a query and no usable cached entry exists
- **THEN** the tool returns a structured error indicating search failure rather than an empty result list
