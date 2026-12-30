import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("every function that stores a file asks", () => {
  it("and no code outside the storage module writes a file by itself", () => {
    const root = join(__dirname, "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (
          e.name === "node_modules" ||
          e.name === ".next" ||
          e.name === "__tests__"
        )
          continue;
        const path = join(dir, e.name);
        if (e.isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(e.name)) {
          const rel = path.slice(root.length + 1).replaceAll("\\", "/");
          // The backup archives are the operator's, not an organisation's files.
          if (
            rel.startsWith("lib/storage/") ||
            rel.startsWith("lib/jobs/backup/")
          )
            continue;
          const text = readFileSync(path, "utf8");
          if (/PutObjectCommand|writeFile\(|createWriteStream\(/.test(text))
            hits.push(rel);
        }
      }
    };
    for (const d of ["lib", "app", "components", "hooks"]) walk(join(root, d));
    expect(hits).toEqual([]);
  });
});
