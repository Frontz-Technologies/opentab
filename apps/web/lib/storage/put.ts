import { mkdir, writeFile } from "fs/promises";
import { dirname } from "path";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { resolveLocalPath } from "./local-path";
import { orgStorageBytes } from "./usage";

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

async function isDemoOrg(orgId: string): Promise<boolean> {
  // A deployment without the demo never looks.
  if (process.env.DEMO_SAMPLE_DATA_ENABLED !== "true") return false;
  return inOrg(
    { orgId },
    async (db) => {
      const [row] = await db
        .select({ isDemo: organisations.isDemo })
        .from(organisations)
        .where(eq(organisations.id, orgId))
        .limit(1);
      return row?.isDemo === true;
    },
    { readOnly: true },
  );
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
export function orgOfKey(key: string): string {
  return key.split("/")[0]!;
}

/**
 * Runs `store` for a file of `incomingBytes` into the organisation's folder.
 * Any other organisation than a demo one is not measured at all; for a demo
 * one the stored total plus the file must stay within the limit, else
 * `StorageLimitError`.
 */
export async function withUploadRoom<T>(
  key: string,
  incomingBytes: number,
  store: () => Promise<T>,
): Promise<T> {
  const orgId = orgOfKey(key);
  if (!(await isDemoOrg(orgId))) return store();
  return inTurn(orgId, async () => {
    if (
      (await orgStorageBytes(orgId)) + incomingBytes >
      DEMO_UPLOAD_LIMIT_BYTES
    ) {
      throw new StorageLimitError();
    }
    return store();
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
    const target = resolveLocalPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
  });
}
