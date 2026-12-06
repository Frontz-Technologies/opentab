import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

export type ReadCappedResult =
  | { kind: "ok"; buffer: Buffer; sha256: string }
  | { kind: "too_large" };

/**
 * Pair it with `download(part, { maxBytes: limit + 1 })`: the server drops
 * bytes past `maxBytes` silently, so only the extra byte shows a file is too
 * big. Reads a download stream to the end, hashing as it goes. Stops at the first
 * byte past `limit`. The stream is always finished or destroyed before this
 * settles: the connection serves one download at a time and hangs otherwise.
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
