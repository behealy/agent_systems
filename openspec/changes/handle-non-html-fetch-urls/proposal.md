# Proposal

## Why

`web_fetch` today hard-fails on anything that isn't HTML/text/XML/JSON. URLs pointing at PDFs (papers, invoices, manuals) and other common documents are a large share of real agent fetches, and the current error ("unsupported content type") gives the agent nothing to act on and no way to get the content. AnythingLLM solves this by HEAD-detecting the type and routing non-HTML URLs through its file processors, including PDF text extraction, directly inside its link-scrape tool.

## What Changes

- `web_fetch` routes non-HTML responses by media type instead of failing outright:
  - `application/pdf` → download (bounded by the existing size cap/timeout) and return extracted plain text in the same response shape (`content`, plus `mediaType: "application/pdf"`).
  - Other binary/unparseable types (images, audio, archives, docx, etc.) → structured error that names the detected media type and states the fetch policy, so the calling agent can hand the URL to a more appropriate tool.
- Media-type detection uses the response `Content-Type`, falling back to extension inference when the header is missing or `application/octet-stream` (e.g. `.pdf` URLs served generically).
- PDF extraction text is Markdown-agnostic plain text, cached exactly like HTML content (same TTL/stale semantics), and truncated by the same `maxLength` logic.

Assumption recorded: PDF support only for v1 (covers the dominant case with one small dependency); Office documents and other formats remain structured errors. If you want docx/xlsx extraction too, say so and we widen scope before implementation.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: the `web_fetch` tool requirement's "non-HTML resource" behavior splits into "parseable document (PDF)" and "unsupported type" outcomes, with a `mediaType` field in responses. (Delta based on the `improve-web-fetch-and-result-hygiene` + `add-fetch-token-estimate` requirement text; composes with them.)

## Impact

- Code: `src/tools.ts` (fetch routing + PDF branch), `src/types.ts` (`mediaType?` on `FetchPayload`, error payloads gain `mediaType?`), new `src/pdf.ts` wrapper around the extractor.
- New dependency: a pure-JS PDF text extractor (see design.md decision; candidates `pdf-parse`/`pdfjs-dist` legacy build). No native modules - Docker image unchanged.
- Security: fetching user/agent-supplied URLs already exists; PDF parsing adds a malformed-file attack surface, mitigated by running extraction under a try/catch + size bound and never executing embedded PDF content (JS/links ignored - text layer only).
- Tests: new fixtures - a small valid PDF, a corrupted PDF, a large-PDF case.
