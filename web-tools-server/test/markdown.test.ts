import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../src/markdown.js";

/*
 * Fixture-driven checks for htmlToMarkdown. Each case pins one behavior the
 * design doc required: junk removal, absolute URLs, badge-image dropping,
 * GFM tables (Turndown has none built in), and long-URL stripping.
 */

const BASE = "https://example.com/docs/page";

describe("markdown extraction (3.1/3.2)", () => {
  it("simple table renders as a GFM pipe table", () => {
    const md = htmlToMarkdown(
      `<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>`,
      BASE,
    );
    expect(md).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |");
  });

  it("escapes pipes inside cells", () => {
    const md = htmlToMarkdown(
      `<table><tr><th>h</th></tr><tr><td>a|b</td></tr></table>`,
      BASE,
    );
    expect(md).toContain("a\\|b");
  });

  it("colspan repeats cells across the grid", () => {
    const md = htmlToMarkdown(
      `<table><tr><th>h1</th><th>h2</th><th>h3</th></tr><tr><td colspan="2">x</td><td>y</td></tr></table>`,
      BASE,
    );
    expect(md).toContain("| x | x | y |");
  });

  it("rowspan repeats cells down the grid", () => {
    const md = htmlToMarkdown(
      `<table><tr><th>n</th><th>v</th></tr><tr><td rowspan="2">r</td><td>1</td></tr><tr><td>2</td></tr></table>`,
      BASE,
    );
    expect(md).toContain("| r | 1 |");
    expect(md).toContain("| r | 2 |");
  });

  it("removes nav/footer/header/aside/hidden junk", () => {
    const md = htmlToMarkdown(
      `<nav>NAVJUNK</nav><header>HDRJUNK</header><aside>ASIDEJUNK</aside>` +
      `<footer>FOOTJUNK</footer><div aria-hidden="true">ARIAJUNK</div>` +
      `<div style="display:none">DISPNONE</div><p>KEEP</p>`,
      BASE,
    );
    for (const junk of ["NAVJUNK", "HDRJUNK", "ASIDEJUNK", "FOOTJUNK", "ARIAJUNK", "DISPNONE"]) {
      expect(md).not.toContain(junk);
    }
    expect(md).toContain("KEEP");
  });

  it("resolves relative links against the base URL", () => {
    const md = htmlToMarkdown(`<p><a href="../a">text</a> <a href="/b?x=1#f">rel</a></p>`, BASE);
    expect(md).toContain("[text](https://example.com/a)");
    expect(md).toContain("[rel](https://example.com/b?x=1#f)");
  });

  it("drops badge/tracking images but keeps content images", () => {
    const md = htmlToMarkdown(
      `<img src="https://img.shields.io/badge-build-passing-green.svg">` +
      `<img src="/img/real.png" alt="diag">`,
      BASE,
    );
    expect(md).not.toContain("shields.io");
    expect(md).toContain("![diag](https://example.com/img/real.png)");
  });

  it("converts headings, fenced code, and lists", () => {
    const md = htmlToMarkdown(
      `<h2>Title</h2><ul><li>item</li></ul><pre><code class="language-js">let a = 1;</code></pre>`,
      BASE,
    );
    expect(md).toContain("## Title");
    expect(md).toMatch(/^-\s+item$/m);
    expect(md).toContain("```js\nlet a = 1;\n```");
  });

  it("strips markdown links whose URL is 200+ chars, keeping the text", () => {
    const long = "https://example.com/" + "a".repeat(250);
    const md = htmlToMarkdown(`<p><a href="${long}">tracked link</a></p>`, BASE);
    expect(md).toContain("tracked link");
    expect(md).not.toContain("](");
  });
});
