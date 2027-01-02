import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

export type ReadCappedResult =
  { kind: "ok"; buffer: Buffer; sha256: string } | { kind: "too_large" };

/**
 * Always finishes or destroys the stream, else the connection hangs. Request
 * with `maxBytes: limit + 1`: the server drops bytes past it silently.
 */
export async function readCapped(
  stream: Readable,
  limit: number,
): Promise<ReadCappedResult> {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    stream.destroy();
    throw new Error("invalid limit");
  }
  const hash = createHash("sha256");
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) return { kind: "too_large" };
      hash.update(buf);
      chunks.push(buf);
    }
    return {
      kind: "ok",
      buffer: Buffer.concat(chunks),
      sha256: hash.digest("hex"),
    };
  } finally {
    stream.destroy();
  }
}
