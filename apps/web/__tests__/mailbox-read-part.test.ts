import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { readCapped } from "@/lib/mailbox/read-part";

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

describe("readCapped", () => {
  it("accepts exactly the limit and returns the hash", async () => {
    const data = Buffer.from("0123456789");
    const stream = Readable.from([data]);
    const result = await readCapped(stream, 10);
    expect(result).toEqual({
      kind: "ok",
      buffer: data,
      sha256: sha256(data),
    });
    expect(stream.destroyed).toBe(true);
  });

  it("stops at the first byte past the limit and destroys the stream", async () => {
    const stream = Readable.from([Buffer.from("abcdef")]);
    expect(await readCapped(stream, 5)).toEqual({ kind: "too_large" });
    expect(stream.destroyed).toBe(true);
  });

  it("counts across chunks", async () => {
    const stream = Readable.from([
      Buffer.from("12345"),
      Buffer.from("67890"),
      Buffer.from("a"),
    ]);
    expect(await readCapped(stream, 10)).toEqual({ kind: "too_large" });
    expect(stream.destroyed).toBe(true);
  });

  it("reads an empty stream", async () => {
    const result = await readCapped(Readable.from([]), 100);
    expect(result).toMatchObject({
      kind: "ok",
      sha256: sha256(Buffer.alloc(0)),
    });
  });

  it("rethrows a stream error and destroys the stream", async () => {
    const stream = new Readable({
      read() {
        this.push(Buffer.from("ab"));
        this.destroy(new Error("boom"));
      },
    });
    await expect(readCapped(stream, 100)).rejects.toThrow("boom");
    expect(stream.destroyed).toBe(true);
  });

  it("refuses a limit that could mean no limit, and destroys the stream", async () => {
    for (const limit of [0, Number.NaN, -1]) {
      const stream = Readable.from([Buffer.from("x")]);
      await expect(readCapped(stream, limit)).rejects.toThrow("invalid limit");
      expect(stream.destroyed).toBe(true);
    }
  });
});
