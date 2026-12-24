import { readdir, stat } from "fs/promises";
import { join } from "path";
import { resolveLocalPath } from "./local-path";

export type StoredObject = { key: string; size: number; modified: Date };

async function walk(dirKey: string, found: StoredObject[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(resolveLocalPath(dirKey));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  for (const name of names) {
    const key = join(dirKey, name).replaceAll("\\", "/");
    try {
      const info = await stat(resolveLocalPath(key));
      if (info.isDirectory()) await walk(key, found);
      else found.push({ key, size: info.size, modified: info.mtime });
    } catch (err) {
      // gone between readdir and stat
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}

/**
 * Every stored object under the organisation's folder, with its size: local
 * disk or S3, whichever is configured. Attachments, temp uploads, import
 * files and packages all live there.
 */
export async function listOrgObjects(orgId: string): Promise<StoredObject[]> {
  const found: StoredObject[] = [];
  if (!process.env.S3_ENDPOINT) {
    await walk(orgId, found);
    return found;
  }
  const { s3Client, BUCKET } = await import("./s3-client");
  const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  let token: string | undefined;
  do {
    const page = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: `${orgId}/`,
        ContinuationToken: token,
      }),
    );
    for (const o of page.Contents ?? []) {
      if (o.Key)
        found.push({
          key: o.Key,
          size: o.Size ?? 0,
          modified: o.LastModified ?? new Date(0),
        });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return found;
}

/** The total size of everything stored for the organisation, in bytes. */
export async function orgStorageBytes(orgId: string): Promise<number> {
  return (await listOrgObjects(orgId)).reduce((n, o) => n + o.size, 0);
}
