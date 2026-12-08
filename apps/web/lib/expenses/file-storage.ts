import { createHash, randomUUID } from "crypto";
import { createLogger } from "@/lib/logging";
import {
  isOrgStorageKey,
  isOrgTempKey,
  resolveLocalPath,
  safeExtension,
} from "@/lib/storage";

const log = createLogger("file-storage");

const useS3 = !!process.env.S3_ENDPOINT;

// ---------------------------------------------------------------------------
// S3 backend (when S3_ENDPOINT is configured)
// ---------------------------------------------------------------------------

async function s3() {
  const { s3Client, BUCKET } = await import("@/lib/storage/s3-client");
  const {
    PutObjectCommand,
    GetObjectCommand,
    CopyObjectCommand,
    DeleteObjectCommand,
  } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");

  return {
    s3Client,
    BUCKET,
    PutObjectCommand,
    GetObjectCommand,
    CopyObjectCommand,
    DeleteObjectCommand,
    getSignedUrl,
  };
}

// ---------------------------------------------------------------------------
// Local filesystem backend (default — no S3 config needed)
// ---------------------------------------------------------------------------

// Every local path comes from `resolveLocalPath`, which throws for a key that
// leaves the uploads folder.
async function fs() {
  const { mkdir, writeFile, readFile, rename, unlink } =
    await import("fs/promises");
  const { dirname } = await import("path");
  return { mkdir, writeFile, readFile, rename, unlink, dirname };
}

// ---------------------------------------------------------------------------
// Exported API — same signatures regardless of backend
// ---------------------------------------------------------------------------

export async function storeFile(
  orgId: string,
  expenseId: string,
  buffer: Buffer,
  originalName: string,
): Promise<string> {
  const ext = safeExtension(originalName);
  const key = `${orgId}/expenses/${expenseId}.${ext}`;
  const backend = useS3 ? "s3" : "local";

  log.info("storing file", {
    orgId,
    expenseId,
    ext,
    sizeBytes: buffer.length,
    backend,
  });

  if (useS3) {
    const { s3Client, BUCKET, PutObjectCommand } = await s3();
    await s3Client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer }),
    );
  } else {
    const { mkdir, writeFile, dirname } = await fs();
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
  }

  log.debug("file stored", { orgId, expenseId, key, backend });
  return key;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Stores a received source document at `<orgId>/sources/<sha256>.<ext>`.
 * Keyed by content hash, not by expense id, so a source outlives any expense
 * or invoice that references it. Idempotent: the same bytes map to the same
 * key. `delete-expense-files` never deletes keys under `sources/`.
 */
export async function storeSourceFile(
  orgId: string,
  sha256: string,
  buffer: Buffer,
  originalName: string,
): Promise<string> {
  if (!SHA256_HEX.test(sha256)) {
    throw new Error("storeSourceFile: sha256 must be 64 lowercase hex chars");
  }
  const actual = createHash("sha256").update(buffer).digest("hex");
  if (actual !== sha256) {
    throw new Error("storeSourceFile: sha256 does not match the file content");
  }

  const ext = safeExtension(originalName);
  const key = `${orgId}/sources/${sha256}.${ext}`;
  const backend = useS3 ? "s3" : "local";

  log.info("storing source file", {
    orgId,
    ext,
    sizeBytes: buffer.length,
    backend,
  });

  if (useS3) {
    const { s3Client, BUCKET, PutObjectCommand } = await s3();
    await s3Client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer }),
    );
  } else {
    const { mkdir, writeFile, dirname } = await fs();
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
  }

  return key;
}

export async function getFile(relativePath: string): Promise<Buffer> {
  const backend = useS3 ? "s3" : "local";
  log.debug("retrieving file", { relativePath, backend });

  if (useS3) {
    const { s3Client, BUCKET, GetObjectCommand } = await s3();
    const response = await s3Client.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: relativePath }),
    );
    const stream = response.Body;
    if (!stream) throw new Error("Empty response body");
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } else {
    const { readFile } = await fs();
    return readFile(resolveLocalPath(relativePath));
  }
}

export async function getPresignedUrl(
  key: string,
  expiresIn = 3600,
): Promise<string | null> {
  if (!useS3) return null;
  const { s3Client, BUCKET, GetObjectCommand, getSignedUrl } = await s3();
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    { expiresIn },
  );
}

export function generateTempId(): string {
  return `tmp_${randomUUID()}`;
}

export async function storeTempFile(
  orgId: string,
  tempId: string,
  buffer: Buffer,
  originalName: string,
): Promise<string> {
  const ext = safeExtension(originalName);
  const key = `${orgId}/expenses/tmp/${tempId}.${ext}`;
  const backend = useS3 ? "s3" : "local";

  log.info("storing temp file", {
    orgId,
    tempId,
    ext,
    sizeBytes: buffer.length,
    backend,
  });

  if (useS3) {
    const { s3Client, BUCKET, PutObjectCommand } = await s3();
    await s3Client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer }),
    );
  } else {
    const { mkdir, writeFile, dirname } = await fs();
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
  }

  return key;
}

export async function storeImportTempFile(
  orgId: string,
  importId: string,
  buffer: Buffer,
  originalName: string,
): Promise<string> {
  const ext = safeExtension(originalName);
  const key = `${orgId}/imports/tmp/${importId}.${ext}`;
  const backend = useS3 ? "s3" : "local";

  log.info("storing import temp file", {
    orgId,
    importId,
    ext,
    sizeBytes: buffer.length,
    backend,
  });

  if (useS3) {
    const { s3Client, BUCKET, PutObjectCommand } = await s3();
    await s3Client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer }),
    );
  } else {
    const { mkdir, writeFile, dirname } = await fs();
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
  }

  return key;
}

export async function getImportTempFile(relativePath: string): Promise<Buffer> {
  return getFile(relativePath);
}

export async function moveTempToExpense(
  tempRelativePath: string,
  orgId: string,
  expenseId: string,
): Promise<string> {
  if (!isOrgTempKey(orgId, tempRelativePath)) {
    throw new Error("Invalid temp file key");
  }
  const ext = safeExtension(tempRelativePath);
  const finalKey = `${orgId}/expenses/${expenseId}.${ext}`;
  const backend = useS3 ? "s3" : "local";

  log.info("moving temp file to expense", {
    orgId,
    expenseId,
    backend,
  });

  if (useS3) {
    const { s3Client, BUCKET, CopyObjectCommand, DeleteObjectCommand } =
      await s3();
    await s3Client.send(
      new CopyObjectCommand({
        Bucket: BUCKET,
        CopySource: `${BUCKET}/${tempRelativePath}`,
        Key: finalKey,
      }),
    );
    await s3Client.send(
      new DeleteObjectCommand({ Bucket: BUCKET, Key: tempRelativePath }),
    );
  } else {
    const { mkdir, rename, dirname } = await fs();
    const from = resolveLocalPath(tempRelativePath);
    const to = resolveLocalPath(finalKey);
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
  }

  log.debug("temp file moved", { orgId, expenseId, finalKey });
  return finalKey;
}

// Detects "the file isn't there" across both backends without falling back
// to message-string regex. Local FS throws NodeJS.ErrnoException with
// `code === "ENOENT"`; AWS SDK v3 throws errors with `name === "NoSuchKey"`
// or `"NotFound"` and `$metadata.httpStatusCode === 404`. All four are
// structured fields that the SDKs reliably set — the prior regex on
// `err.message` was paranoia layered on top of the proper checks and is
// dropped to avoid false positives on unrelated errors whose messages
// happen to contain "NotFound".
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

/**
 * Stores a file a user added to an expense at
 * `<orgId>/expenses/<expenseId>/<attachmentId>.<ext>`. The attachment id is in
 * the key, so a second file never overwrites the first. `ext` comes from the
 * detected file type, never from the file name.
 */
export async function storeExpenseFile(
  orgId: string,
  expenseId: string,
  attachmentId: string,
  buffer: Buffer,
  ext: string,
): Promise<string> {
  const key = `${orgId}/expenses/${expenseId}/${attachmentId}.${ext}`;
  if (!isOrgStorageKey(orgId, key)) throw new Error("Invalid file key");

  if (useS3) {
    const { s3Client, BUCKET, PutObjectCommand } = await s3();
    await s3Client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer }),
    );
  } else {
    const { mkdir, writeFile, dirname } = await fs();
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
  }
  return key;
}

/** Deletes one stored file by key. A file that is already gone is not an error. */
export async function deleteStoredFile(key: string): Promise<void> {
  await deleteTempFile(key);
}

export async function deleteTempFile(key: string): Promise<void> {
  const backend = useS3 ? "s3" : "local";

  try {
    if (useS3) {
      const { s3Client, BUCKET, DeleteObjectCommand } = await s3();
      await s3Client.send(
        new DeleteObjectCommand({ Bucket: BUCKET, Key: key }),
      );
    } else {
      const { unlink } = await fs();
      await unlink(resolveLocalPath(key));
    }
    log.debug("temp file deleted", { key, backend });
  } catch (err) {
    if (isMissingFileError(err)) return;
    throw err;
  }
}

/**
 * Removes one source file. Only a key under the organisation's own
 * `sources/` folder is accepted; anything else throws. A file that is already
 * gone is not an error.
 */
export async function deleteSourceFile(
  orgId: string,
  key: string,
): Promise<void> {
  if (!key.startsWith(`${orgId}/sources/`) || key.includes("..")) {
    throw new Error(
      "deleteSourceFile: key is not in the organisation's folder",
    );
  }
  await deleteTempFile(key);
}
