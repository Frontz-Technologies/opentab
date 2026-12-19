import { readdir, stat } from "fs/promises";
import { join } from "path";
import { resolveLocalPath } from "./local-path";

export interface LocalFileInfo {
  /** The file name inside the folder, without a path. */
  name: string;
  /** Last change, in ms since the epoch. */
  mtimeMs: number;
}

/**
 * Local-only listing; returns [] when S3 is configured, and a missing folder is
 * empty. Only caller sweeps temp files putFileStream leaves on disk if the
 * process is killed.
 */
export async function listLocalFiles(dirKey: string): Promise<LocalFileInfo[]> {
  if (process.env.S3_ENDPOINT) return [];
  const dir = resolveLocalPath(dirKey);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const files: LocalFileInfo[] = [];
  for (const name of names) {
    try {
      const info = await stat(join(dir, name));
      if (info.isFile()) files.push({ name, mtimeMs: info.mtimeMs });
    } catch {
      // gone between readdir and stat
    }
  }
  return files;
}
