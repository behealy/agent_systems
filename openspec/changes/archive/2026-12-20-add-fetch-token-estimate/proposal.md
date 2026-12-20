# Proposal

## Why

`web_fetch` truncates content to `maxLength` and reports a `truncated` boolean, but callers have no size signal for what they got or what they'd get with a larger `maxLength`. Agents therefore re-fetch at max size blindly or miss content past the cut. AnythingLLM reports result size in tokens to its agent at every step; a cheap equivalent here helps calling agents decide whether to re-fetch with a larger bound.

## What Changes

- `web_fetch` responses gain two additive fields: `contentLength` (character count of the returned content) and `totalLength` (character count of the fully extracted text before truncation), plus `estTokens` (rough token estimate of the returned content, `ceil(chars / 4)` - deliberately a labeled estimate, not a tokenizer dependency).
- Fields are included for cache hits and fresh fetches alike; cached payloads written before the change compute `contentLength`/`estTokens` from the stored content at read time, and omit `totalLength` when it was not stored.
- On truncation (`truncated: true`), the response message makes the remaining length explicit so the agent can request exactly the right `maxLength` next time.

No input-schema changes; purely additive output fields.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`: the `web_fetch` tool requirement now reports content-size metadata. (Delta based on the `improve-web-fetch-and-result-hygiene` requirement text; composes with it.)

## Impact

- Code: `src/types.ts` (`FetchPayload` optional fields), `src/tools.ts` `fetchPage` (compute on write and on legacy-read paths), `test/tools.test.ts`.
- No new dependencies (no tiktoken-style tokenizer - a named estimate keeps it dependency-free; see "why not exact tokens" in the spec's rationale note is intentionally omitted: rationale lives here).
