import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
// The storage layer uses the original filename's extension. Allow safe
// spaces and Unicode in it, but never a path separator or an rclone delimiter.
const attachmentKey = new RegExp(
  `^${uuid}/expenses/(?:${uuid}/)?${uuid}(?:\\.[^/\\\\\\u0000-\\u001f]+)?$(?![\\s\\S])`,
  "i",
);

// Source documents are stored by content hash (see storeSourceFile): a
// lowercase sha256 plus an optional extension of 1-10 lowercase letters or
// digits.
// The org id is lowercase here (Postgres emits lowercase uuids); the
// attachment key above is case-insensitive for legacy reasons.
const sourceKey = new RegExp(
  `^${uuid}/sources/[a-f0-9]{64}(?:\\.[a-z0-9]{1,10})?$(?![\\s\\S])`,
);

const manifestSchema = z
  .object({
    version: z.literal(1),
    files: z.array(
      z.object({
        path: z
          .string()
          .refine((p) => attachmentKey.test(p) || sourceKey.test(p)),
        size: z.number().int().nonnegative(),
        sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable(),
      }),
    ),
  })
  .refine(
    ({ files }) =>
      new Set(files.map(({ path }) => path.toLowerCase())).size ===
      files.length,
    "Duplicate attachment keys in backup manifest",
  );

export type BackupManifest = z.infer<typeof manifestSchema>;

export function parseBackupManifest(value: unknown): BackupManifest {
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid backup manifest");
  return parsed.data;
}

export async function verifyAttachment(
  directory: string,
  file: BackupManifest["files"][number],
): Promise<void> {
  const path = join(directory, file.path);
  try {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.size !== file.size ||
      (await realpath(path)) !== path
    ) {
      throw new Error("File metadata mismatch");
    }
    if (file.sha256) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      if (hash.digest("hex") !== file.sha256)
        throw new Error("File hash mismatch");
    }
  } catch {
    throw new Error(`Missing or invalid attachment in backup: ${file.path}`);
  }
}
