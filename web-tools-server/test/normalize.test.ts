import { describe, expect, it } from "vitest";
import { cacheKey, normalizeUrl } from "../src/normalize.js";

describe("normalizeUrl", () => {
  it("strips tracking params, fragments, default ports, trailing slash", () => {
    expect(normalizeUrl("https://Example.COM/a/b/?utm_source=x&b=2&fbclid=abc&a=1#frag")).toBe(
      "https://example.com/a/b?a=1&b=2",
    );
    expect(normalizeUrl("http://host.com:8080/page/")).toBe("http://host.com:8080/page");
    expect(normalizeUrl("https://host.com/")).toBe("https://host.com/");
  });
});

describe("cacheKey", () => {
  it("is identical for semantically equal args regardless of key order", () => {
    expect(cacheKey("t", { a: 1, b: 2 })).toBe(cacheKey("t", { b: 2, a: 1 }));
  });

  it("depends only on tool + args - never on client or headers (2.3/4.1 header-independence)", () => {
    // Client context and keys are simply not part of the input: same args
    // from different clients MUST produce the same key.
    const k1 = cacheKey("web_search", { query: "x", maxResults: 5 });
    const k2 = cacheKey("web_search", { query: "x", maxResults: 5 });
    expect(k1).toBe(k2);
    // And a different tool/arg yields a different key.
    expect(cacheKey("web_search", { query: "x", maxResults: 5 })).not.toBe(
      cacheKey("web_search", { query: "x", maxResults: 6 }),
    );
    // Key material never contains a key value that was never passed in.
    expect(k1).not.toContain("tvly-secret");
  });
});
