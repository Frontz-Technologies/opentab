import { readdir, stat, unlink } from "fs/promises";
import { join } from "path";
import { z } from "zod";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:cleanup-temp-files");

// ageHours <= 0 would put cutoff in the future and mass-delete every tmp/. zod
// rejects it so the job fails loudly instead of silently deleting.
const cleanupPayloadSchema = z.object({
  ageHours: z.number().finite().int().positive().max(720),
});

// Deletes files older than ageHours under each org's expenses/tmp/. Missing
// dirs are quiet; S3 uses bucket lifecycle rules instead.
export async function processCleanupTempFiles(
  rawPayload: unknown,
): Promise<{ deleted: number }> {
  const { ageHours } = cleanupPayloadSchema.parse(rawPayload);

  if (process.env.S3_ENDPOINT) {
    log.info("S3 backend in use — relying on bucket lifecycle, no-op");
    return { deleted: 0 };
  }

  const uploadsDir = process.env.UPLOADS_DIR || join(process.cwd(), "uploads");
  const cutoff = Date.now() - ageHours * 60 * 60 * 1000;
  let deleted = 0;

  let orgs: string[];
  try {
    orgs = await readdir(uploadsDir);
  } catch {
    return { deleted: 0 };
  }

  async function sweepDir(prefix: string): Promise<number> {
    let n = 0;
    let files: string[];
    try {
      files = await readdir(prefix);
    } catch {
      return 0;
    }
    for (const file of files) {
      const fullPath = join(prefix, file);
      try {
        const s = await stat(fullPath);
        if (s.mtimeMs < cutoff) {
          await unlink(fullPath);
          n++;
        }
      } catch {
        // file vanished between readdir and stat/unlink — ignore
      }
    }
    return n;
  }

  for (const org of orgs) {
    deleted += await sweepDir(join(uploadsDir, org, "expenses", "tmp"));
    deleted += await sweepDir(join(uploadsDir, org, "imports", "tmp"));
  }

  log.info("cleanup-temp-files completed", { ageHours, deleted });
  return { deleted };
}
