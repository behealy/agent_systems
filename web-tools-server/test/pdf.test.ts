import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractPdfText, PdfError } from "../src/pdf.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pdfBytes = (f: string) => readFileSync(path.join(here, "fixtures", f));

describe("pdf extraction (9.1)", () => {
  it("extracts text from a 2-page text PDF", async () => {
    const r = await extractPdfText(pdfBytes("two-page.pdf"), 15000);
    expect(r.pages).toBe(2);
    expect(r.text).toContain("FIRSTPAGE-TEXT-42");
    expect(r.text).toContain("SECONDPAGE-TEXT-43");
  });

  it("maps an unparseable file to reason=corrupt", async () => {
    await expect(extractPdfText(pdfBytes("corrupt.pdf"), 15000)).rejects.toThrow(/corrupt/);
    const err = await extractPdfText(pdfBytes("corrupt.pdf"), 15000).catch((e) => e as PdfError);
    expect(err).toBeInstanceOf(PdfError);
    expect((err as PdfError).reason).toBe("corrupt");
  });

  it("maps a hanging parse to reason=timeout", async () => {
    const hang = () => new Promise<never>(() => undefined);
    const err = await extractPdfText(Buffer.from("ignored"), 25, hang).catch((e) => e as PdfError);
    expect((err as PdfError).reason).toBe("timeout");
  });

  it("maps empty extraction to reason=no-text-layer (never an empty success)", async () => {
    const blank = async () => ({ text: "   \n  ", pages: 1 });
    const err = await extractPdfText(Buffer.from("ignored"), 1000, blank).catch((e) => e as PdfError);
    expect((err as PdfError).reason).toBe("no-text-layer");
  });
});
