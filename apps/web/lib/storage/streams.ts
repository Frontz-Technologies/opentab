import { createReadStream, createWriteStream } from "fs";
import { stat, unlink } from "fs/promises";
import { pipeline } from "stream/promises";
import { Transform, pipeline as pipelineCb, type Readable } from "stream";
import { resolveLocalPath } from "./local-path";
import { writeLocal } from "./local-write";
import { StorageLimitError, withUploadRoom } from "./put";

// Backend is picked per call: S3 when S3_ENDPOINT is set, local disk otherwise.

function isS3Enabled(): boolean {
  return !!process.env.S3_ENDPOINT;
}

/**
 * Opens a stored object for reading without buffering it. A missing object
 * rejects with an error that `isMissingFileError` recognises. `toBrowser`: the
 * stream is the body of a response, so a paused reader must not cut it.
 */
export async function getFileStream(
  key: string,
  { toBrowser = false } = {},
): Promise<Readable> {
  if (isS3Enabled()) {
    const { s3Client, s3BrowserClient, BUCKET } = await import("./s3-client");
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const client = toBrowser ? s3BrowserClient : s3Client;
    const response = await client.send(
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

  await writeLocal(key, (tmp) => pipeline(stream, createWriteStream(tmp)));
}

/** The whole object in memory. */
export async function getFile(key: string): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of await getFileStream(key)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** A link the browser reads S3 with; null on local disk. */
export async function getPresignedUrl(
  key: string,
  expiresIn = 3600,
): Promise<string | null> {
  if (!isS3Enabled()) return null;
  const { s3Client, BUCKET } = await import("./s3-client");
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    { expiresIn },
  );
}

// Detects missing files across backends via structured fields: ENOENT,
// NoSuchKey/NotFound, or HTTP 404.
export function isMissingFileError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  const name = (err as { name?: string }).name;
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
  return (
    code === "ENOENT" ||
    name === "NoSuchKey" ||
    name === "NotFound" ||
    status === 404
  );
}

/** Deletes a stored object. A key that is already gone is not an error. */
export async function deleteStoredFile(key: string): Promise<void> {
  try {
    if (isS3Enabled()) {
      const { s3Client, BUCKET } = await import("./s3-client");
      const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
      await s3Client.send(
        new DeleteObjectCommand({ Bucket: BUCKET, Key: key }),
      );
    } else {
      await unlink(resolveLocalPath(key));
    }
  } catch (err) {
    if (!isMissingFileError(err)) throw err;
  }
}
