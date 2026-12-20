// Direct dependency on pdfjs-dist (Mozilla's PDF.js) instead of the pdf-parse
// wrapper: the wrapper is a solo-maintainer package that pinned its own pdfjs
// and had gone ~14 months without a release (supply-chain review, Dec 2026).
// Parsing hostile PDFs is exactly the job we want sourced from a first-party
// Mozilla artifact we version ourselves. We use the "legacy" Node build, which
// runs without a DOM.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export type PdfFailReason = "corrupt" | "encrypted" | "no-text-layer" | "timeout";

export class PdfError extends Error {
  constructor(readonly reason: PdfFailReason) {
    super(`pdf ${reason}`);
  }
}

export type PdfParser = (buffer: Buffer) => Promise<{ text: string; pages: number }>;

export const defaultPdfParser: PdfParser = async (buffer) => {
  // verbosity 0: pdfjs logs warnings for every quirk in real-world PDFs; we
  // only care about hard failures.
  const task = getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
  const doc = await task.promise;
  try {
    const parts: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      // items are positioned text runs; single-space join keeps words apart
      // without preserving layout we cannot represent in plain text anyway.
      parts.push(content.items.map((it) => ("str" in it ? String(it.str) : "")).join(" "));
    }
    return { text: parts.join("\n\n"), pages: doc.numPages };
  } finally {
    // cleanup releases page resources; destroy tears down the loading task
    // (in pdfjs v6 destroy() is on the task, not the document proxy).
    await doc.cleanup().catch(() => undefined);
    await task.destroy().catch(() => undefined);
  }
};

/**
 * Extract the text layer of a PDF buffer, racing the parse against timeoutMs.
 * Failures map to tagged reasons; an extractable-but-empty PDF is no-text-layer
 * (never an empty success).
 */
export async function extractPdfText(
  buffer: Buffer,
  timeoutMs: number,
  parse: PdfParser = defaultPdfParser,
): Promise<{ text: string; pages: number }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      parse(buffer),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new PdfError("timeout")), timeoutMs);
      }),
    ]);
    const text = r.text.trim();
    if (text === "") throw new PdfError("no-text-layer");
    return { text, pages: r.pages };
  } catch (e) {
    if (e instanceof PdfError) throw e;
    // pdfjs errors are plain-ish objects carrying a stable `name`.
    const name = String((e as { name?: string })?.name ?? "");
    if (name === "PasswordException") throw new PdfError("encrypted");
    if (name === "InvalidPDFException") throw new PdfError("corrupt");
    const msg = String((e as Error)?.message ?? e).toLowerCase();
    if (msg.includes("password") || msg.includes("encrypt")) throw new PdfError("encrypted");
    if (msg.includes("invalid pdf") || msg.includes("structure") || msg.includes("header")) throw new PdfError("corrupt");
    throw new PdfError("corrupt");
  } finally {
    clearTimeout(timer);
  }
}
