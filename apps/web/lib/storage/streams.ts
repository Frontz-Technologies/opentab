import { randomUUID } from "crypto";
import { createReadStream, createWriteStream } from "fs";
import { mkdir, rename, stat, unlink } from "fs/promises";
import { dirname } from "path";
import { pipeline } from "stream/promises";
import { Transform, pipeline as pipelineCb, type Readable } from "stream";
import { resolveLocalPath } from "./local-path";
import { StorageLimitError, withUploadRoom } from "./put";

// Streaming counterparts of the buffered helpers in
// lib/expenses/file-storage.ts. Backend is picked per call: S3 when S3_ENDPOINT
// is set, local disk otherwise.

function isS3Enabled(): boolean {
  return !!process.env.S3_ENDPOINT;
}

/**
 * Opens a stored object for reading without buffering it. A missing object
 * rejects with an error that `isMissingFileError` recognises.
 */
export async function getFileStream(key: string): Promise<Readable> {
  if (isS3Enabled()) {
    const { s3Client, BUCKET } = await import("./s3-client");
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const response = await s3Client.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    );
    if (!response.Body) throw new Error("Empty response body");
    return response.Body as Readable;
  }

  const path = resolveLocalPath(key);
  // createReadStream reports ENOENT asynchronously; stat first so callers
  // get the missing-file error from this call.
  await stat(path);
  return createReadStream(path);
}

const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 6;

/**
 * Windows refuses to replace a file that another handle holds for a moment: a
 * second writer of the same key mid-rename, a virus scanner or the indexer
 * looking at a fresh file. The lock clears in milliseconds, so retry a few
 * times, then fail with the original error. Other errors fail at once.
 */
async function renameOverTarget(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (
        attempt >= RENAME_ATTEMPTS ||
        !code ||
        !RENAME_RETRY_CODES.has(code)
      ) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

/**
 * On local disk, writes to a temp file and renames on success, so a failed
 * stream never leaves a partial file at the final key.
 */
export async function putFileStream(
  key: string,
  stream: Readable,
): Promise<void> {
  // The size is not known up front: for a demo organisation the write stops
  // with `StorageLimitError` once the room it has left is used up.
  await withUploadRoom(key, 0, (roomLeft) =>
    writeStream(key, roomLeft === null ? stream : limited(stream, roomLeft)),
  );
}

/** `stream`, failing with `StorageLimitError` after `roomLeft` bytes. */
function limited(stream: Readable, roomLeft: number): Readable {
  let seen = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      done(seen > roomLeft ? new StorageLimitError() : null, chunk);
    },
  });
  // pipeline passes an error of either side on and cleans both up.
  pipelineCb(stream, counter, () => undefined);
  return counter;
}

async function writeStream(key: string, stream: Readable): Promise<void> {
  if (isS3Enabled()) {
    const { s3Client, BUCKET } = await import("./s3-client");
    const { Upload } = await import("@aws-sdk/lib-storage");
    await new Upload({
      client: s3Client,
      params: { Bucket: BUCKET, Key: key, Body: stream },
      // One 5 MB part at a time. The default of four holds 20 MB in memory.
      queueSize: 1,
    }).done();
    return;
  }

  const target = resolveLocalPath(key);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    await pipeline(stream, createWriteStream(tmp));
    await renameOverTarget(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/** Deletes a stored object. A key that is already gone is not an error. */
export async function deleteStoredFile(key: string): Promise<void> {
  if (isS3Enabled()) {
    const { s3Client, BUCKET } = await import("./s3-client");
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    return;
  }
  await unlink(resolveLocalPath(key)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
  });
}
