import { InvalidPDFException, PDFParse, PasswordException } from "pdf-parse";

export type PdfFailReason = "corrupt" | "encrypted" | "no-text-layer" | "timeout";

export class PdfError extends Error {
  constructor(readonly reason: PdfFailReason) {
    super(`pdf ${reason}`);
  }
}

export type PdfParser = (buffer: Buffer) => Promise<{ text: string; pages: number }>;

export const defaultPdfParser: PdfParser = async (buffer) => {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const r = await parser.getText();
    return { text: r.text ?? "", pages: r.total ?? 0 };
  } finally {
    await parser.destroy().catch(() => undefined);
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
    if (e instanceof PasswordException) throw new PdfError("encrypted");
    if (e instanceof InvalidPDFException) throw new PdfError("corrupt");
    const msg = String((e as Error)?.message ?? e).toLowerCase();
    if (msg.includes("password") || msg.includes("encrypt")) throw new PdfError("encrypted");
    throw new PdfError("corrupt");
  } finally {
    clearTimeout(timer);
  }
}
