import { randomUUID } from "crypto";
import { createReadStream, createWriteStream } from "fs";
import { mkdir, rename, stat, unlink } from "fs/promises";
import { dirname, join, resolve, sep } from "path";
import { pipeline } from "stream/promises";
import type { Readable } from "stream";

// Streaming counterparts of the buffered helpers in
// lib/expenses/file-storage.ts. The backend is chosen per call (S3 when
// S3_ENDPOINT is set, local disk otherwise) so tests can switch it.

function isS3Enabled(): boolean {
  return !!process.env.S3_ENDPOINT;
}

/**
 * Resolves a storage key to an absolute path under the uploads directory.
 * Throws when the key points outside it.
 */
function resolveLocalPath(key: string): string {
  const root = resolve(
    process.env.UPLOADS_DIR || join(process.cwd(), "uploads"),
  );
  const target = resolve(root, key);
  if (!target.startsWith(root + sep)) {
    throw new Error("Invalid storage key");
  }
  return target;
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

/**
 * Writes a stream to storage. On local disk the data goes to a temp file
 * that is renamed on success, so a failed stream never leaves a partial
 * file at the final key.
 */
export async function putFileStream(
  key: string,
  stream: Readable,
): Promise<void> {
  if (isS3Enabled()) {
    const { s3Client, BUCKET } = await import("./s3-client");
    const { Upload } = await import("@aws-sdk/lib-storage");
    await new Upload({
      client: s3Client,
      params: { Bucket: BUCKET, Key: key, Body: stream },
    }).done();
    return;
  }

  const target = resolveLocalPath(key);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    await pipeline(stream, createWriteStream(tmp));
    await rename(tmp, target);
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
