import TurndownService from "turndown";
import { parse, type HTMLElement } from "node-html-parser";

/** Page scaffolding (menus, banners, embeds...) that is never document content. */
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

/** Escape "|" as "\|" so a pipe inside cell text can't split the row. */
function escapePipes(text: string): string {
  return text.replace(/(?<!\\)((?:\\{2})*)\|/g, "$1\\|");
}

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

interface TableCell { text: string; across: number; down: number }

/** Every table row: its cells with text plus colspan/rowspan, spans clamped to the grid limits. */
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
 * Render an <table> element as a Markdown pipe table.
 *
 * Turndown (our HTML->Markdown converter) has no table support, so this
 * function handles tables itself. It solves three problems:
 * - Markdown tables are strict grids, but HTML tables have colspan/rowspan.
 *   A spanned cell's text is copied into every grid slot it covers
 *   (Markdown cannot express merged cells, so repetition is the closest).
 * - A Markdown table must have a header row; a table with no header gets an
 *   empty one instead of losing its data.
 * - A "|" inside cell text would split the row, so it is escaped to "\|".
 *
 * MAX_COLUMNS/MAX_ROWS cap the output size against hostile HTML like
 * rowspan="999999". On any error the caller gets "" - a missing table is
 * preferred over a failed fetch.
 */
export function tableToGfm(table: HTMLElement): string {
  const rows = rowCells(table);
  if (rows.length === 0) return "";
  const firstTr = table.querySelector("tr");
  const hasHead = !!table.querySelector("thead tr") || (!!firstTr && firstTr.querySelector("th") !== null);

  // Fill rowspan cells from previous rows first, then place this row's own
  // cells into the first free columns of the grid.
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

/** Convert HTML to Markdown for model consumption.
 * Steps: remove scaffolding/hidden elements, make link/image URLs absolute,
 * drop badge images, then run Turndown (headings/lists/code as Markdown,
 * tables via tableToGfm). Finally drop tracking links with absurdly long URLs
 * (text kept) and collapse excess blank lines. */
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
    // Take tables over from Turndown entirely: tableToGfm reads the DOM node,
    // Turndown's flattened cell text (content) is not used.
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
