import TurndownService from "turndown";
import { parse, type HTMLElement } from "node-html-parser";

/** Structural/junk elements removed before conversion (AnythingLLM parity). */
const JUNK_SELECTORS = [
  "script", "style", "noscript", "nav", "footer", "header", "aside",
  "iframe", "svg", "[role=navigation]", "[role=banner]", "[role=contentinfo]",
  "[aria-hidden=true]", "[hidden]",
];

/** Image hosts that render as badges/avatars, never content. */
const BADGE_HOSTS = [
  "camo.githubusercontent.com", "shields.io", "img.shields.io", "badge.fury.io",
  "badges.gitter.im", "coveralls.io", "travis-ci.org", "avatars.githubusercontent.com",
];

const MAX_COLUMNS = 64;
const MAX_ROWS = 256;

const absUrl = (u: string, base: string): string => {
  try { return new URL(u, base).href; } catch { return u; }
};

/** Escape pipes the way GFM expects: a pipe with an even run of backslashes before it. */
function escapePipes(text: string): string {
  return text.replace(/(?<!\\)((?:\\{2})*)\|/g, "$1\\|");
}

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

interface TableCell { text: string; across: number; down: number }

/** Pull every tr's cells out as {text, colspan, rowspan}, spans clamped to the grid budget. */
function rowCells(table: HTMLElement): TableCell[][] {
  const rows = Array.from(table.querySelectorAll("tr"));
  const out: TableCell[][] = [];
  for (const row of rows) {
    const cells: TableCell[] = [];
    for (const cell of Array.from(row.querySelectorAll("td,th"))) {
      const span = (attr: string, max: number): number => {
        const n = parseInt(cell.getAttribute(attr) ?? "1", 10);
        return Number.isFinite(n) && n > 1 ? Math.min(n, max) : 1;
      };
      cells.push({ text: collapse(cell.textContent ?? ""), across: span("colspan", MAX_COLUMNS), down: span("rowspan", MAX_ROWS) });
    }
    out.push(cells);
  }
  return out;
}

/**
 * Serialize an already-parsed <table> DOM node as a GitHub-flavored Markdown
 * pipe table. HTML parsing is NOT done here (node-html-parser + Turndown's
 * own parser handle that); this is only the table -> Markdown serialization,
 * needed because Turndown ships no table rule and its default flattening
 * destroys cell/column structure.
 *
 * The three non-obvious jobs this does:
 * 1. Rectangularize: HTML tables are jagged (colspan/rowspan), GFM tables
 *    must be a strict grid. Spans are rendered by repeating the cell text
 *    into every grid slot they cover - a lossy but readable choice, since
 *    Markdown cannot express merged cells.
 * 2. Satisfy GFM syntax: a header row + `| --- |` separator are mandatory,
 *    so a headerless table gets a synthetic empty header rather than
 *    dropping its data.
 * 3. Escape pipes per GFM's rule (a pipe preceded by an even run of
 *    backslashes) so a cell containing "|" cannot split the row.
 *
 * Hostile-markup budget: spans are clamped to MAX_COLUMNS/MAX_ROWS so a
 * crafted rowspan="999999" cannot inflate the grid (and output size)
 * quadratically. Throws are caught by the caller's rule (renders "") and
 * ultimately by fetchPage's htmlToText fallback; never fatal.
 *
 * Accepted losses vs. a browser: nested cell markup collapses to text,
 * tfoot renders in document order, merged cells repeat their text.
 */
export function tableToGfm(table: HTMLElement): string {
  const rows = rowCells(table);
  if (rows.length === 0) return "";
  const firstTr = table.querySelector("tr");
  const hasHead = !!table.querySelector("thead tr") || (!!firstTr && firstTr.querySelector("th") !== null);

  // Grid fill: pending rowspans occupy columns in following rows.
  type Line = (string | null)[];
  const grid: Line[] = [];
  const pending: { untilRow: number; col: number; text: string }[] = [];
  const used = rows.slice(0, MAX_ROWS);
  used.forEach((cells, ri) => {
    const line: Line = [];
    for (const p of pending) if (p.untilRow > ri && p.col < MAX_COLUMNS) line[p.col] = p.text;
    let ci = 0;
    for (const cell of cells) {
      while (line[ci] !== undefined && ci < MAX_COLUMNS) ci++;
      if (ci >= MAX_COLUMNS) break;
      for (let k = 0; k < cell.across && ci + k < MAX_COLUMNS; k++) {
        line[ci + k] = cell.text;
        if (cell.down > 1) pending.push({ untilRow: ri + cell.down, col: ci + k, text: cell.text });
      }
      ci += cell.across;
    }
    grid.push(line);
  });
  for (const row of grid) for (let i = 0; i < MAX_COLUMNS; i++) if (row[i] === undefined) row[i] = null;

  let width = 0;
  for (const line of grid) for (let i = 0; i < MAX_COLUMNS; i++) if (line[i] !== null && line[i] !== undefined) width = Math.max(width, i + 1);
  if (width === 0) return "";

  const renderRow = (cells: (string | null)[], header: boolean): string => {
    const parts: string[] = [];
    for (let i = 0; i < width; i++) parts.push(escapePipes(header ? (cells[i] ?? "") : (cells[i] ?? "")));
    return `| ${parts.join(" | ")} |`;
  };

  const lines: string[] = [];
  const body = hasHead ? grid.slice(1) : grid;
  if (hasHead) lines.push(renderRow(grid[0]!, true));
  else lines.push(`| ${Array(width).fill("").join(" | ")} |`);
  lines.push(`| ${Array(width).fill("---").join(" | ")} |`);
  for (const line of body) lines.push(renderRow(line, false));
  return lines.join("\n");
}

/** Convert HTML to Markdown: pre-clean junk, absolutize URLs, drop badges, then Turndown + GFM tables. */
export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const root = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });

  for (const sel of JUNK_SELECTORS) {
    for (const el of root.querySelectorAll(sel)) el.remove();
  }
  for (const el of root.querySelectorAll("[style]")) {
    const s = (el.getAttribute("style") ?? "").toLowerCase();
    if (/display\s*:\s*none/.test(s) || /visibility\s*:\s*hidden/.test(s)) el.remove();
  }
  if (baseUrl) {
    for (const a of root.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") ?? "";
      if (/^\s*(javascript|data):/i.test(href)) { a.removeAttribute("href"); continue; }
      a.setAttribute("href", absUrl(href, baseUrl));
    }
    for (const img of root.querySelectorAll("img[src]")) {
      let resolved = absUrl(img.getAttribute("src") ?? "", baseUrl);
      let host = "";
      try { host = new URL(resolved).hostname; } catch { /* keep */ }
      if (BADGE_HOSTS.some((b) => host === b || host.endsWith(`.${b}`))) { img.remove(); continue; }
      img.setAttribute("src", resolved);
    }
  }

  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  td.addRule("gfmTable", {
    // Claims the whole <table> subtree; turndown's flattened children
    // (_content) are discarded because tableToGfm re-walks the DOM itself.
    filter: (node) => node.nodeName === "TABLE",
    replacement: (_content, node) => {
      try {
        return `\n\n${tableToGfm(node as unknown as HTMLElement)}\n\n`;
      } catch {
        return "";
      }
    },
  });
  td.addRule("compactLink", {
    filter: (node) => node.nodeName === "A",
    replacement: (content, node) => {
      const href = (node as { getAttribute?: (n: string) => string | null }).getAttribute?.("href") ?? "";
      if (!href || /^\s*(javascript|data):/i.test(href)) return content;
      return content ? `[${content}](${href})` : "";
    },
  });

  let md = td.turndown(root.toString());
  // Post-pass: strip links/images whose URL is 200+ chars (keep link text), collapse 4+ newlines.
  md = md
    .replace(/\[([^\]]*)\]\(\s*<?[^)\s]{200,}>?\s*\)/g, "$1")
    .replace(/!\[([^\]]*)\]\(\s*<?[^)\s]{200,}>?\s*\)/g, "")
    .replace(/\n{4,}/g, "\n\n\n");
  return md.trim();
}
