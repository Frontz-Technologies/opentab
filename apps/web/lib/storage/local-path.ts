import { join, resolve, sep } from "path";

/**
 * Resolves a storage key to an absolute path under the uploads directory of
 * the local backend. Throws when the key points outside it. Every local
 * read, write, move and delete goes through this function.
 */
export function resolveLocalPath(key: string): string {
  if (typeof key !== "string" || key.includes("\0")) {
    throw new Error("Invalid storage key");
  }
  const root = resolve(
    process.env.UPLOADS_DIR || join(process.cwd(), "uploads"),
  );
  const target = resolve(root, key);
  if (!target.startsWith(root + sep)) {
    throw new Error("Invalid storage key");
  }
  return target;
}
