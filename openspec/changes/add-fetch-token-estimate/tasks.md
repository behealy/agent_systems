# Tasks

## 1. Payload fields

- [x] 1.1 Add optional `contentLength`, `totalLength`, `estTokens` to `FetchPayload` in `src/types.ts`; add `estimateTokens(text)` (`Math.ceil(length / 4)`) exported from `src/tools.ts` or a shared util. Verify: type-level compile passes; unit test asserts `estimateTokens("")` = 0 and `estimateTokens("x".repeat(9))` = 3.

## 2. Compute on write and read

- [x] 2.1 In `fetchPage`, populate the three fields when building a fresh payload (`totalLength` only when truncated). On cache-read (fresh or stale), fill `contentLength`/`estTokens` when absent (legacy entries) and omit `totalLength` when not stored. Verify: tests for (a) fresh truncated fetch exposes all three, (b) fresh untruncated omits `totalLength`, (c) legacy cached payload (written without the fields) is served with computed `contentLength`/`estTokens` and no `totalLength`.

## 3. Verification

- [x] 3.1 Run `npm test`; live smoke: `web_fetch` a long page with `maxLength: 1000`, confirm `truncated: true`, `totalLength` > `contentLength`, and that a repeat call (cache hit) still reports the metadata.
