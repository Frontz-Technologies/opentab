import { createHash } from "crypto";
import { createLogger } from "@/lib/logging";
import {
  putObject,
  isOrgStorageKey,
  resolveLocalPath,
  safeExtension,
} from "@/lib/storage";

const log = createLogger("file-storage");

const useS3 = !!process.env.S3_ENDPOINT;

async function s3() {
  const { s3Client, BUCKET } = await import("@/lib/storage/s3-client");
  const { GetObjectCommand, CopyObjectCommand, DeleteObjectCommand } =
    await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");

  return {
    s3Client,
    BUCKET,
    GetObjectCommand,
    CopyObjectCommand,
    DeleteObjectCommand,
    getSignedUrl,
  };
}

// Every local path comes from `resolveLocalPath`, which throws for a key that
// leaves the uploads folder.
async function fs() {
  const { mkdir, readFile, rename, unlink } = await import("fs/promises");
  const { dirname } = await import("path");
  return { mkdir, readFile, rename, unlink, dirname };
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Keyed by content hash, not expense id, so a source outlives any expense or
 * invoice referencing it. Idempotent; delete-expense-files skips sources/.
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

  await putObject(key, buffer);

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

  await putObject(key, buffer);

  return key;
}

export async function getImportTempFile(relativePath: string): Promise<Buffer> {
  return getFile(relativePath);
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
 * Only keys under the org's own sources/ folder are accepted; anything else
 * throws. A file that is already gone is not an error.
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
