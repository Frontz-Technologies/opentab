import { describe, expect, it } from "vitest";
import { checkReceiptFile } from "@/lib/expenses/file-checks";

const pdf = (tag: string) => Buffer.from(`%PDF-1.4 ${tag}`);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png body"),
]);
describe("receipt file checks", () => {
  it("reads the type from the bytes, not the name", () => {
    expect(checkReceiptFile(pdf("a"))).toMatchObject({ ok: true, ext: "pdf" });
    expect(checkReceiptFile(png)).toMatchObject({ ok: true, ext: "png" });
    expect(
      checkReceiptFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    ).toMatchObject({ ok: true, ext: "jpg" });
    const webp = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.from([0, 0, 0, 0]),
      Buffer.from("WEBPVP8 "),
    ]);
    expect(checkReceiptFile(webp)).toMatchObject({ ok: true, ext: "webp" });
    expect(checkReceiptFile(Buffer.from("MZ\x90\x00 an exe"))).toEqual({
      ok: false,
      code: "type",
    });
    expect(checkReceiptFile(Buffer.from("<html>%PDF-</html>"))).toEqual({
      ok: false,
      code: "type",
    });
    expect(checkReceiptFile(Buffer.alloc(0))).toEqual({
      ok: false,
      code: "empty",
    });
  });

  it("caps the size at 10 MiB", () => {
    const limit = 10 * 1024 * 1024;
    const body = (n: number) =>
      Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(n - 5)]);
    expect(checkReceiptFile(body(limit)).ok).toBe(true);
    expect(checkReceiptFile(body(limit + 1))).toEqual({
      ok: false,
      code: "tooLarge",
    });
  });
});
