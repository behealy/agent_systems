# Tasks

## 1. PDF extraction seam

- [x] 1.1 Add `pdf-parse` (+ minimal local typings or `@types` shim) as a dependency and create `src/pdf.ts` exporting `extractPdfText(buffer: Buffer, timeoutMs: number): Promise<{ text: string; pages: number }>` that races the parse against a timer and maps failure modes to tagged reasons: `corrupt`, `encrypted`, `no-text-layer`, `timeout`. Verify: `test/pdf.test.ts` with fixtures - a 2-page text PDF (text contains known strings), a generated corrupt file (reason `corrupt`), a PDF whose parse is stubbed to hang (reason `timeout`).

## 2. Fetch routing

- [x] 2.1 Add `PDF_PARSE_TIMEOUT_MS` (default 15000) to `src/config.ts` + README env table; add `mediaType?: string` to `FetchPayload` and an `inferMediaTypeFromPath(url)` helper (`.pdf` → `application/pdf`, else undefined). Verify: config unit test for default/override; helper table test (`.PDF`, `.pdf?x=1`, no extension).
- [x] 2.2 In `fetchPage`, after the bounded download: classify by final `Content-Type` (or inferred when missing/`application/octet-stream`); route `application/pdf` buffers through `extractPdfText` and build the payload with `content` = extracted text and `mediaType: "application/pdf"`; for every other non-readable type return the structured error naming the media type and policy. Extraction failures return the tagged reason as a structured error and never cache an error. Verify: tool-level tests - PDF fixture URL returns text + `mediaType` + size metadata; corrupt PDF returns structured error and nothing written to cache; `image/png` error message contains `image/png`; `.pdf` served as `application/octet-stream` routes to extraction.
- [x] 2.3 Update the `web_fetch` MCP tool description in `src/app.ts` to state pages + PDF support and the size-metadata fields. Verify: tool-list response text check in `test/app.test.ts`.

## 3. Verification

- [x] 3.1 Run `npm test`; live smoke against the dev server: `web_fetch` a real public PDF (e.g. an arXiv abstract) confirming extracted text and `mediaType`, then repeat to confirm a cache hit with metadata, and `web_fetch` a `.jpg` URL confirming the named-type refusal.

## Implementation note (2026-12-20, post-review)

Task 1.1 was implemented with `pdf-parse` v2 as written. During the dependency security pass the maintainer requested replacing the (inactive, solo-maintainer) `pdf-parse` wrapper with a direct `pdfjs-dist` v6 dependency; `src/pdf.ts` now calls `getDocument` from `pdfjs-dist/legacy/build/pdf.mjs` behind the identical `extractPdfText`/`PdfError` seam. All tests for this change pass unchanged; live arXiv PDF smoke re-verified byte-identical.
