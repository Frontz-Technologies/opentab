import { randomUUID } from "crypto";
import { mkdir, rename, unlink } from "fs/promises";
import { dirname } from "path";
import { resolveLocalPath } from "./local-path";

const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 6;

/**
 * Windows refuses to replace a file that another handle holds for a moment: a
 * second writer of the same key mid-rename, a virus scanner or the indexer
 * looking at a fresh file. The lock clears in milliseconds, so retry a few
 * times, then fail with the original error. Other errors fail at once.
 */
async function renameOverTarget(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (
        attempt >= RENAME_ATTEMPTS ||
        !code ||
        !RENAME_RETRY_CODES.has(code)
      ) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

/**
 * Writes the local file of `key` through a temporary file beside it, so a write
 * that fails or is read half way leaves the file that was there untouched.
 */
export async function writeLocal(
  key: string,
  write: (tmp: string) => Promise<unknown>,
): Promise<void> {
  const target = resolveLocalPath(key);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    await write(tmp);
    await renameOverTarget(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}
