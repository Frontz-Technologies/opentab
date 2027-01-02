import { join, resolve, sep } from "path";

/**
 * Every local read, write, move and delete goes through this; a key outside the
 * uploads directory throws.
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
