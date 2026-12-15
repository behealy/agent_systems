import { describe, expect, it } from "vitest";
import { BackendUnavailable, braveSearch, duckduckgoSearch, searxngSearch, tavilySearch } from "../src/backends.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("backend adapters (mocked HTTP)", () => {
  it("tavily maps results to {title,url,snippet}", async () => {
    const fetchImpl = async () =>
      jsonResponse({ results: [{ title: "A", url: "https://a.com", content: "snippet <b>bold</b>" }] });
    const r = await tavilySearch("q", 5, "key", fetchImpl as typeof fetch);
    expect(r).toEqual([{ title: "A", url: "https://a.com", snippet: "snippet bold" }]);
  });

  it("brave maps web.results", async () => {
    const fetchImpl = async () =>
      jsonResponse({ web: { results: [{ title: "B", url: "https://b.com", description: "desc" }] } });
    const r = await braveSearch("q", 5, "key", fetchImpl as typeof fetch);
    expect(r[0]).toEqual({ title: "B", url: "https://b.com", snippet: "desc" });
  });

  it("searxng maps results", async () => {
    const fetchImpl = async () => jsonResponse({ results: [{ title: "S", url: "https://s.com", content: "c" }] });
    const r = await searxngSearch("q", 5, "http://sx.local", fetchImpl as typeof fetch);
    expect(r[0]!.url).toBe("https://s.com");
  });

  it("duckduckgo parses anchors and decodes uddg redirect", async () => {
    const html = `
      <div class="result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fd.com%2Fx&amp;rut=abc">D&nbsp;Title</a></h2>
      <a class="result__snippet" href="#">Some <b>snippet</b></a></div>`;
    const fetchImpl = async () => new Response(html, { headers: { "content-type": "text/html" } });
    const r = await duckduckgoSearch("q", 5, fetchImpl as typeof fetch);
    expect(r[0]).toEqual({ title: "D Title", url: "https://d.com/x", snippet: "Some snippet" });
  });

  it("429 raises rate-limited BackendUnavailable", async () => {
    const fetchImpl = async () => new Response("{}", { status: 429 });
    await expect(tavilySearch("q", 5, "key", fetchImpl as typeof fetch)).rejects.toThrow(/rate-limited/);
  });

  it("500 raises error BackendUnavailable", async () => {
    const fetchImpl = async () => new Response("{}", { status: 500 });
    await expect(braveSearch("q", 5, "key", fetchImpl as typeof fetch)).rejects.toBeInstanceOf(BackendUnavailable);
  });
});
