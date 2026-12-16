import { describe, it, expect } from "vitest";
import { sniffFile, cleanName, safeFileName } from "@/lib/mailbox/sniff";

describe("sniffFile", () => {
  it("names a PDF, a JPEG and a PNG by their bytes", () => {
    expect(sniffFile(Buffer.from("%PDF-1.7\n..."))).toEqual({
      mime: "application/pdf",
      ext: "pdf",
    });
    expect(sniffFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      mime: "image/jpeg",
      ext: "jpg",
    });
    expect(
      sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toEqual({ mime: "image/png", ext: "png" });
  });

  it("refuses a zip, html, nothing, and a cut-off PNG signature", () => {
    expect(sniffFile(Buffer.from("PK\x03\x04"))).toBeNull();
    expect(sniffFile(Buffer.from("<html>"))).toBeNull();
    expect(sniffFile(Buffer.alloc(0))).toBeNull();
    expect(
      sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a])),
    ).toBeNull();
  });
});

describe("cleanName", () => {
  it("returns an empty string for a non-string", () => {
    expect(cleanName(null, 100)).toBe("");
    expect(cleanName(42 as unknown as string, 100)).toBe("");
  });

  it("removes control, bidi and zero-width characters", () => {
    expect(cleanName("a\u0000b‮c​d", 100)).toBe("abcd");
  });

  it("turns path separators into underscores and drops leading dots", () => {
    expect(cleanName("a/b\\c:d", 100)).toBe("a_b_c_d");
    const traversal = cleanName("../../etc/passwd", 100);
    expect(traversal).not.toContain("/");
    expect(traversal.startsWith(".")).toBe(false);
  });

  it("collapses spaces", () => {
    expect(cleanName("hello   world", 100)).toBe("hello world");
  });

  it("cuts by code points, never inside a surrogate pair", () => {
    const five = "\u{1F600}\u{1F389}\u{1F680}\u{1F308}\u{1F525}";
    expect(cleanName(five, 3)).toBe("\u{1F600}\u{1F389}\u{1F680}");
  });
});

describe("cleanName and broken Unicode", () => {
  it("never keeps a lone surrogate, which the store and jsonb refuse", () => {
    const name = cleanName("A\uDC42.pdf", 100);
    expect(name.isWellFormed()).toBe(true);
    expect(name).toBe("A�.pdf");
    expect(safeFileName("A\uDC42\uD800", "pdf").isWellFormed()).toBe(true);
  });

  it("drops U+0000", () => {
    expect(cleanName("a\u0000b.pdf", 100)).toBe("ab.pdf");
  });
});

describe("safeFileName", () => {
  it("takes the extension from the bytes, not the name", () => {
    expect(safeFileName("invoice.pdf", "png")).toBe("invoice.png");
  });

  it("falls back to a fixed name", () => {
    expect(safeFileName(undefined, "pdf")).toBe("attachment.pdf");
  });

  it("is at most 100 characters and keeps the extension", () => {
    const name = safeFileName("a".repeat(300), "pdf");
    expect(name.length).toBeLessThanOrEqual(100);
    expect(name.endsWith(".pdf")).toBe(true);
  });

  it("strips a bidi override", () => {
    const name = safeFileName("evil‮gnp.exe", "pdf");
    expect(name).not.toContain("‮");
    expect(name.endsWith(".pdf")).toBe(true);
  });
});
