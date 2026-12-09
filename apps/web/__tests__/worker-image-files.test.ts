import { existsSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, resolve, sep } from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The worker runs from source (`tsx worker.ts`) inside the Docker images and
 * the images copy only some folders. A file the worker imports that no COPY
 * line brings in kills the worker at runtime ("Cannot find module"). This
 * walks the worker's import graph and checks every file under apps/web
 * against the COPY lines of each image stage that runs the worker.
 */

const webDir = resolve(__dirname, "..");
const repoDir = resolve(webDir, "../..");

const EXTENSIONS = ["", ".ts", ".tsx", ".json", "/index.ts", "/index.tsx"];

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(webDir, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null; // a package from node_modules
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      const clause = ts.isImportDeclaration(node) ? node.importClause : null;
      const typeOnly =
        (ts.isImportDeclaration(node) && clause?.isTypeOnly) ||
        (ts.isExportDeclaration(node) && node.isTypeOnly);
      if (spec && ts.isStringLiteral(spec) && !typeOnly) specs.push(spec.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specs;
}

/** Every file under apps/web that the worker can load. */
function workerFiles(): string[] {
  const seen = new Set<string>();
  const queue = [join(webDir, "worker.ts")];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith(".json")) continue;
    for (const spec of runtimeImports(file)) {
      const next = resolveImport(file, spec);
      if (next) queue.push(next);
    }
  }
  return [...seen].map((f) => relative(repoDir, f).split(sep).join("/"));
}

/** Source paths of the COPY lines in one stage, relative to the repo. */
function copiedPaths(dockerfile: string, stage: string): string[] {
  const text = readFileSync(join(repoDir, dockerfile), "utf8");
  const paths: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const from = /^FROM\s+\S+(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) {
      current = from[1] ?? "";
      continue;
    }
    if (current !== stage) continue;
    const copy = /^COPY\s+(.*)$/.exec(line);
    if (!copy) continue;
    const args = copy[1].split(/\s+/).filter((a) => !a.startsWith("--"));
    for (const src of args.slice(0, -1)) {
      paths.push(src.replace(/^\/app\//, "").replace(/\/$/, ""));
    }
  }
  return paths;
}

const STAGES = [
  { dockerfile: "docker/Dockerfile", stage: "runner" },
  { dockerfile: "apps/web/Dockerfile", stage: "runner" },
  { dockerfile: "apps/web/Dockerfile", stage: "backup-runner" },
];

describe("worker image files", () => {
  const files = workerFiles().filter((f) => f.startsWith("apps/web/"));

  it("finds the worker's own files in the import graph", () => {
    expect(files).toContain("apps/web/worker.ts");
    expect(files).toContain("apps/web/lib/accountant-package/build-package.ts");
    expect(files).toContain("apps/web/messages/en.json");
  });

  it.each(STAGES)(
    "$dockerfile stage $stage copies every file the worker imports",
    ({ dockerfile, stage }) => {
      const copied = copiedPaths(dockerfile, stage);
      const uncovered = files.filter(
        (f) => !copied.some((c) => f === c || f.startsWith(`${c}/`)),
      );
      expect(uncovered).toEqual([]);
    },
  );
});
