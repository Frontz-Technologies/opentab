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
 * The files directly inside a storage folder on the local backend, with
 * their last change time. A folder that does not exist is empty. Object
 * storage has no counterpart: the only caller that needs this is the sweep
 * of temp files that `putFileStream` leaves on local disk when a process is
 * killed, and an S3 upload never leaves such a file.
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
