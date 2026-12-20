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

describe("date normalization (5.1/5.2)", () => {
  it("normalizeDate accepts ISO date, ISO datetime, RFC form; rejects garbage/empty/non-string", async () => {
    const { normalizeDate } = await import("../src/backends.js");
    expect(normalizeDate("2026-07-01")).toBe("2026-07-01T00:00:00.000Z");
    expect(normalizeDate("2026-07-01T12:30:00+02:00")).toBe("2026-07-01T10:30:00.000Z");
    expect(normalizeDate("Tue, 01 Jul 2026 00:00:00 GMT")).toBe("2026-07-01T00:00:00.000Z");
    expect(normalizeDate("not a date")).toBeUndefined();
    expect(normalizeDate("")).toBeUndefined();
    expect(normalizeDate("   ")).toBeUndefined();
    expect(normalizeDate(1719792000)).toBeUndefined();
    expect(normalizeDate(null)).toBeUndefined();
    expect(normalizeDate(undefined)).toBeUndefined();
  });

  it("searxng publishedDate and tavily published_date map to publishedAt; absent/unparseable omit the key", async () => {
    const sx = await searxngSearch("q", 5, "http://sx.local", ((async () =>
      jsonResponse({ results: [
        { title: "S1", url: "https://s.com/1", content: "c", publishedDate: "2026-07-01" },
        { title: "S2", url: "https://s.com/2", content: "c" },
        { title: "S3", url: "https://s.com/3", content: "c", publishedDate: "garbage" },
      ]})) as typeof fetch));
    expect(sx[0]!.publishedAt).toBe("2026-07-01T00:00:00.000Z");
    expect("publishedAt" in sx[1]!).toBe(false);
    expect("publishedAt" in sx[2]!).toBe(false);
    expect(JSON.parse(JSON.stringify(sx))[1]!.publishedAt).toBeUndefined();
    expect(JSON.stringify(sx)).not.toContain("publishedAt\":null");

    const tv = await tavilySearch("q", 5, "key", ((async () =>
      jsonResponse({ results: [
        { title: "T1", url: "https://t.com/1", content: "c", published_date: "2026-06-15T08:00:00Z" },
        { title: "T2", url: "https://t.com/2", content: "c" },
      ]})) as typeof fetch));
    expect(tv[0]!.publishedAt).toBe("2026-06-15T08:00:00.000Z");
    expect("publishedAt" in tv[1]!).toBe(false);
  });
});

describe("brave facets and request params (6.1/6.2)", () => {
  it("request carries result_filter and text_decorations params", async () => {
    let sentUrl = "";
    const fetchImpl = (async (u: unknown) => {
      sentUrl = String(u);
      return jsonResponse({ web: { results: [] } });
    }) as typeof fetch;
    await braveSearch("a b", 5, "key", fetchImpl);
    expect(sentUrl).toContain("result_filter=web%2Cdiscussions%2Cfaq");
    expect(sentUrl).toContain("text_decorations=false");
    expect(sentUrl).toContain("q=a+b");
  });

  it("web results come first; facets capped and total bounded", async () => {
    const body = {
      web: { results: [1, 2, 3].map((i) => ({ title: `w${i}`, url: `https://w.com/${i}`, description: `d${i}` })) },
      discussions: { pages: [1, 2, 3, 4, 5, 6].map((i) => ({ title: `disc${i}`, url: `https://d.com/${i}`, excerpt: `e${i}` })) },
      faq: {
        mapped: {
          questions: [1, 2].map((i) => ({
            question: `q${i}`, url: `https://f.com/${i}`,
            top_vote: { answers: [{ text: `a${i}x` }, { text: `a${i}y` }] },
          })),
        },
      },
    };
    const r = await braveSearch("q", 10, "key", (async () => jsonResponse(body)) as typeof fetch);
    expect(r.length).toBe(10);
    expect(r.slice(0, 3).map((x) => x.title)).toEqual(["w1", "w2", "w3"]);
    const discs = r.filter((x) => x.title.startsWith("disc")).length;
    const faqs = r.filter((x) => x.title.startsWith("q")).length;
    expect(discs).toBeLessThanOrEqual(5); // floor(10/2)
    expect(faqs).toBeLessThanOrEqual(5);
    expect(r[3]!.title).toBe("disc1");
    expect(r[9]!.url).toBe("https://f.com/1"); // faq fills the tail
    expect(r[9]!.snippet).toBe("a1y"); // total cap trims the 12-item facet mix to 10
  });

  it("web-only payloads behave exactly as before", async () => {
    const r = await braveSearch("q", 5, "key", (async () =>
      jsonResponse({ web: { results: [{ title: "B", url: "https://b.com", description: "desc <b>x</b>" }] } })) as typeof fetch);
    expect(r).toEqual([{ title: "B", url: "https://b.com", snippet: "desc x" }]);
  });
});
