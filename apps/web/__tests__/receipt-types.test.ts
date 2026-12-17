import { describe, it, expect } from "vitest";
import { RECEIPT_TYPES, RECEIPT_FILE_EXTENSIONS } from "@/lib/receipt-limits";
import { sniffReceiptType } from "@/lib/expenses/file-checks";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

const SAMPLES: Record<string, Uint8Array> = {
  pdf: bytes("%PDF-1.7"),
  jpg: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  webp: new Uint8Array([...bytes("RIFF"), 0, 0, 0, 0, ...bytes("WEBP")]),
};

describe("receipt types", () => {
  it("derives the extension list from the table", () => {
    expect(RECEIPT_FILE_EXTENSIONS).toEqual(["pdf", "jpg", "png", "webp"]);
    expect(RECEIPT_FILE_EXTENSIONS).toEqual(RECEIPT_TYPES.map((t) => t.ext));
  });

  it("sniffs every sample to a listed extension and its table mime", () => {
    for (const [ext, sample] of Object.entries(SAMPLES)) {
      const sniffed = sniffReceiptType(sample);
      expect(sniffed?.ext).toBe(ext);
      expect(RECEIPT_FILE_EXTENSIONS).toContain(sniffed?.ext);
      expect(sniffed?.mime).toBe(
        RECEIPT_TYPES.find((t) => t.ext === ext)?.mime,
      );
    }
  });

  it("has a sample for every table row", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(
      [...RECEIPT_FILE_EXTENSIONS].sort(),
    );
  });

  it("rejects unknown bytes", () => {
    expect(sniffReceiptType(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(
      sniffReceiptType(
        new Uint8Array([...bytes("RIFF"), 0, 0, 0, 0, ...bytes("WAVE")]),
      ),
    ).toBeNull();
  });
});
