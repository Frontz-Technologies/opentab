import fs from "node:fs";
import path from "node:path";

export const WEB_ROOT = path.resolve(__dirname, "..", "..");

const SKIP = new Set([
  "node_modules",
  ".next",
  ".turbo",
  "coverage",
  "__tests__",
]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** True when the first statement is a "use server" directive (comments before it are skipped). */
function startsWithUseServer(source: string): boolean {
  let i = 0;
  for (;;) {
    while (i < source.length && /\s/.test(source[i]!)) i++;
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      if (end === -1) return false;
      i = end + 1;
    } else if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 2;
    } else {
      break;
    }
  }
  return (
    source.startsWith('"use server"', i) || source.startsWith("'use server'", i)
  );
}

/** Every "use server" file of the web app, relative to apps/web. */
export function actionFiles(root = WEB_ROOT): string[] {
  return walk(root)
    .filter((f) => startsWithUseServer(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f).split(path.sep).join("/"))
    .sort();
}
