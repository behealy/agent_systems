# Design

## Context

See proposal.md - Why. Current fetch path (`src/tools.ts` `fetchPage`) checks the content type after the response arrives and returns a flat error for non-text types; `improve-web-fetch-and-result-hygiene` adds the streamed bounded read + anchored type guard, and `add-fetch-token-estimate` adds the size metadata - this change builds on both and is sequenced after them. The cache stores `FetchPayload` JSON blobs keyed by `web_fetch` + normalized args.

Reference: AnythingLLM `collector/processLink/helpers/index.js:determineContentType` (HEAD probe + `ACCEPTED_MIMES` routing to a file processor) - we adopt the routing idea but use the final GET response's `Content-Type` instead of a separate HEAD probe (see Decision 2).

## Goals / Non-Goals

- Goals: PDF URLs return extracted text through the same tool; all refusals name the detected media type; extraction stays bounded and crash-safe.
- Non-Goals: docx/xlsx/audio/OCR of scanned PDFs, saving documents anywhere, a general "download file" tool, following PDF-embedded URLs or executing any PDF content.

## Decisions

1. **PDF library: `pdf-parse` (fallback: `pdfjs-dist` legacy build).** `pdf-parse` is pure JS, tiny API (`await pdfParse(buffer)` → `.text` + `.numpages`), no native deps, works in the existing Docker node image. It wraps the older pdf.js, which is acceptable for text-layer extraction. Chosen over `pdfjs-dist` legacy directly (more API code to write) and over shelling out to `pdftotext` (adds a system binary to the image and process-spawn surface). If `pdf-parse`'s maintenance status bites during implementation, swap to `pdfjs-dist` behind the same internal `extractPdfText(buffer)` seam - the seam is why `src/pdf.ts` exists.
2. **Route on the final response `Content-Type` (after redirects), falling back to path-extension inference - no HEAD probe.** AnythingLLM's HEAD request doubles upstream calls and can disagree with the GET. The GET response header is authoritative post-redirect; extension inference only kicks in for missing/`application/octet-stream` headers. Alternative: HEAD-first (as in AnythingLLM) - rejected: extra latency/quota and TOCTOU between HEAD and GET types.
3. **Extraction runs in-process under a hard guard.** Extract only after the full bounded download completes; wrap in try/catch; treat thrown errors and empty extracted text as structured errors (`corrupt PDF` vs `no text layer` based on the library's signal). A malicious PDF can only cost CPU on an already-size-bounded buffer; a timeout is added around the parse via `Promise.race` with a configurable `PDF_PARSE_TIMEOUT_MS` (default 15s) so a parser hang can't wedge the singleflight key. (Node can't preempt sync parse work; the race leaks the stray work but unblocks callers - documented limitation.)
4. **Cache PDF text under the same `web_fetch` key/payload.** `FetchPayload` gains `mediaType?`; downstream tools/clients treat `content` uniformly. No new cache namespace - a URL's media type rarely changes, and the stale-fallback semantics are identical.
5. **Error payloads stay string-first but gain structure.** Tool error content becomes `{ error: string, mediaType?: string }` in the MCP response body JSON; message text names the type (e.g. `unsupported media type image/png; web_fetch handles pages and PDFs only`). Agents already receive the whole JSON blob, so this is additive.
6. **`captureAs` parameter intentionally NOT added.** A `html|text|markdown|raw` knob multiplies cache keys (`maxLength` already does) with no current consumer; revisit when a client asks.

## Risks / Trade-offs

- [Sync PDF parse can peg the event loop for up to the size cap on a 10 MB PDF] → Size cap already limits worst case; parse timeout unblocks callers; if observed in practice, move extraction to a worker thread (kept out of scope).
- [`pdf-parse` text ordering is poor for multi-column PDFs] → Accepted: text is still vastly more useful than a hard error; documented in tool description.
- [Extension inference mislabels exotic URLs (`.pdf` that is actually HTML)] → We only infer when the server header is absent/octet-stream; inference produces a parse attempt whose failure is a clean structured error.
- [Encrypted PDFs throw differently across libraries] → All parse failures map to one structured error family with reason passthrough.

## Migration Plan

Deploy after the two upstream changes land (or rebase deltas). No cache migration: legacy payloads lack `mediaType` and read fine as undefined (= HTML). Rollback = previous image; new PDF entries in cache are plain `content` strings that old code serves as if pages - harmless.

## Open Questions

(None - PDF-only v1 scope is recorded as an assumption in the proposal for the user to confirm at review.)
