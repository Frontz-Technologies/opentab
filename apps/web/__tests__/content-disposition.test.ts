import { describe, expect, it } from "vitest";
import { attachmentDisposition } from "@/lib/content-disposition";

describe("attachmentDisposition", () => {
  it("keeps the plain quoted filename for ASCII names", () => {
    expect(attachmentDisposition("INV-0001.pdf")).toBe(
      'attachment; filename="INV-0001.pdf"',
    );
  });

  it("uses RFC 5987 encoding for non-ASCII names", () => {
    const result = attachmentDisposition("ΤΙΜ-0001.pdf");
    expect(result).toContain("filename=");
    expect(result).toContain("filename*=UTF-8''");
    expect(result).toMatch(/^[\x20-\x7e]*$/);
  });

  it("adds filename* for Latin-1 names so the header stays ASCII", () => {
    const result = attachmentDisposition("FAC-Ñ.pdf");
    expect(result).toBe(
      "attachment; filename=\"FAC-?.pdf\"; filename*=UTF-8''FAC-%C3%91.pdf",
    );
  });

  it("replaces slashes and backslashes instead of dropping the prefix", () => {
    expect(attachmentDisposition("INV-2026/0001.pdf")).toBe(
      'attachment; filename="INV-2026-0001.pdf"',
    );
    expect(attachmentDisposition("INV-2026\\0001.pdf")).toBe(
      'attachment; filename="INV-2026-0001.pdf"',
    );
  });

  it("neutralises CR/LF and escapes quotes in hostile filenames", () => {
    const result = attachmentDisposition('a"b\r\nSet-Cookie: x=1.pdf');
    expect(result).not.toMatch(/[\r\n]/);
    expect(result).toContain('filename="a\\"b');
    expect(result).toContain("filename*=UTF-8''");
  });
});
