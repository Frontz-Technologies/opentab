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

  it("neutralises CR/LF and quotes in hostile filenames", () => {
    const result = attachmentDisposition('a"b\r\nSet-Cookie: x=1.pdf');
    expect(result).not.toMatch(/[\r\n]/);
    expect(result).toContain("filename*=UTF-8''");
  });
});
