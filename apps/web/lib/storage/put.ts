import { writeFile } from "fs/promises";
import { createLogger } from "@/lib/logging";
import { isDemoOrganisation } from "./demo-org";
import { safeExtension } from "./keys";
import { writeLocal } from "./local-write";
import { orgStorageBytes } from "./usage";

const log = createLogger("file-storage");

/** What everything stored for a demo organisation may add up to. */
export const DEMO_UPLOAD_LIMIT_BYTES = 100 * 1024 * 1024;

/** A demo organisation has no room for the file. */
export class StorageLimitError extends Error {
  readonly code = "storage_limit";
  constructor() {
    super("storage_limit");
    this.name = "StorageLimitError";
  }
}

// Whether an organisation is a demo one, per organisation and for a minute:
// a normal organisation costs one lookup, not one per file.
const DEMO_FLAG_TTL_MS = 60_000;
const demoFlags = new Map<string, { demo: boolean; at: number }>();

async function isDemoOrg(orgId: string): Promise<boolean> {
  const known = demoFlags.get(orgId);
  if (known && Date.now() - known.at < DEMO_FLAG_TTL_MS) return known.demo;
  const demo = await isDemoOrganisation(orgId);
  demoFlags.set(orgId, { demo, at: Date.now() });
  return demo;
}

/** Forgets what is known about organisations (tests). */
export function forgetDemoFlags(): void {
  demoFlags.clear();
}

// One store at a time per organisation in this process, so two uploads at the
// same moment do not both pass the check. Several server processes can still
// pass together: the total can then exceed the limit by one file each.
const queues = new Map<string, Promise<unknown>>();

async function inTurn<T>(orgId: string, fn: () => Promise<T>): Promise<T> {
  const before = queues.get(orgId) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(orgId, tail);
  try {
    return await run;
  } finally {
    if (queues.get(orgId) === tail) queues.delete(orgId);
  }
}

/** The organisation a key belongs to: the key starts with its id. */
function orgOfKey(key: string): string {
  return key.split("/")[0]!;
}

/**
 * Runs `store` for a file of `incomingBytes` into the organisation's folder.
 * Only a demo organisation (`organisations.is_demo`) is measured: the stored
 * total plus the file must stay within the limit, else `StorageLimitError`.
 * `store` is told how many bytes may still be written (null: no limit), for a
 * stream whose size is not known up front.
 */
export async function withUploadRoom<T>(
  key: string,
  incomingBytes: number,
  store: (roomLeft: number | null) => Promise<T>,
): Promise<T> {
  const orgId = orgOfKey(key);
  if (!(await isDemoOrg(orgId))) return store(null);
  return inTurn(orgId, async () => {
    const roomLeft = DEMO_UPLOAD_LIMIT_BYTES - (await orgStorageBytes(orgId));
    if (incomingBytes > roomLeft) throw new StorageLimitError();
    return store(roomLeft);
  });
}

/** Stores `body` under `key` on S3 or local disk. The one place a buffered file is written. */
export async function putObject(key: string, body: Buffer): Promise<void> {
  await withUploadRoom(key, body.length, async () => {
    if (process.env.S3_ENDPOINT) {
      const { s3Client, BUCKET } = await import("./s3-client");
      const { PutObjectCommand } = await import("@aws-sdk/client-s3");
      await s3Client.send(
        new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }),
      );
      return;
    }
    await writeLocal(key, (tmp) => writeFile(tmp, body));
  });
}

export async function storeImportTempFile(
  orgId: string,
  importId: string,
  buffer: Buffer,
  originalName: string,
): Promise<string> {
  const ext = safeExtension(originalName);
  const key = `${orgId}/imports/tmp/${importId}.${ext}`;

  log.info("storing import temp file", {
    orgId,
    importId,
    ext,
    sizeBytes: buffer.length,
    backend: process.env.S3_ENDPOINT ? "s3" : "local",
  });

  await putObject(key, buffer);

  return key;
}
