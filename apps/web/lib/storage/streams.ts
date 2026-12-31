import { createReadStream, createWriteStream } from "fs";
import { stat, unlink } from "fs/promises";
import { pipeline } from "stream/promises";
import { Transform, pipeline as pipelineCb, type Readable } from "stream";
import { resolveLocalPath } from "./local-path";
import { writeLocal } from "./local-write";
import { StorageLimitError, withUploadRoom } from "./put";

// Streaming counterparts of the buffered helpers in
// lib/expenses/file-storage.ts. Backend is picked per call: S3 when S3_ENDPOINT
// is set, local disk otherwise.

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
