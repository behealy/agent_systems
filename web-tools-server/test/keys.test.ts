import { describe, expect, it } from "vitest";
import { resolveKey } from "../src/keys.js";
import type { Config } from "../src/config.js";

const base: Config = {
  port: 1,
  dataDir: "",
  searchTtlMs: 1,
  fetchTtlMs: 1,
  fetchTimeoutMs: 30000,
  fetchMaxBytes: 10485760,
  searchSnippetMaxChars: 500,
  pdfParseTimeoutMs: 15000,
  tavilyApiKey: "SERVER-DEFAULT-KEY",
  braveApiKey: undefined,
  searxngBaseUrl: undefined,
};

describe("key resolution (2.3)", () => {
  it("client override header takes precedence over server default", () => {
    const r = resolveKey("tavily", { clientId: "hailey", tavilyApiKey: "HAILEY-KEY" }, base);
    expect(r?.key).toBe("HAILEY-KEY");
    expect(r?.label).toBe("hailey/tavily");
  });

  it("falls back to server default when no override", () => {
    const r = resolveKey("tavily", { clientId: "pi-main" }, base);
    expect(r?.key).toBe("SERVER-DEFAULT-KEY");
    expect(r?.label).toBe("server-default/tavily");
  });

  it("returns undefined when neither is configured (backend skipped)", () => {
    expect(resolveKey("brave", { clientId: "x" }, base)).toBeUndefined();
  });

  it("free backends resolve without keys", () => {
    expect(resolveKey("duckduckgo", { clientId: "x" }, base)?.key).toBe("");
  });

  it("label never contains the key value", () => {
    for (const ctx of [
      { clientId: "hailey", tavilyApiKey: "SECRET123" },
      { clientId: "pi-main" },
    ]) {
      const r = resolveKey("tavily", ctx, base);
      expect(r!.label).not.toContain("SECRET123");
      expect(r!.label).not.toContain("SERVER-DEFAULT-KEY");
    }
  });
});
