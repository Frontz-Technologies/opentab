import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Modules of lib that import each other load in whatever order the bundler
// picks: a production build can then read an export before it exists
// ("Cannot access 'x' before initialization"). Unit tests do not see it.

const root = resolve(__dirname, "..");

function fileOf(from: string, spec: string): string | null {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return null;
  const base = spec.startsWith("@/")
    ? join(root, spec.slice(2))
    : resolve(dirname(from), spec);
  return (
    [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find(
      (path) => existsSync(path) && statSync(path).isFile(),
    ) ?? null
  );
}

/** What `file` imports when it runs: type-only imports are gone once compiled. */
function importsOf(file: string): string[] {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: file,
  });
  return ts
    .createSourceFile("out.js", outputText, ts.ScriptTarget.ESNext)
    .statements.flatMap((s) => {
      if (!ts.isImportDeclaration(s) && !ts.isExportDeclaration(s)) return [];
      const spec = s.moduleSpecifier;
      const to =
        spec && ts.isStringLiteral(spec) ? fileOf(file, spec.text) : null;
      return to ? [to] : [];
    });
}

/** The groups of files that reach each other (Tarjan's algorithm). */
function circles(graph: Map<string, string[]>): string[][] {
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const found: string[][] = [];
  function visit(file: string) {
    order.set(file, order.size);
    low.set(file, order.get(file)!);
    stack.push(file);
    for (const next of graph.get(file) ?? []) {
      if (!order.has(next)) visit(next);
      else if (!stack.includes(next)) continue;
      low.set(file, Math.min(low.get(file)!, low.get(next)!));
    }
    if (low.get(file) !== order.get(file)) return;
    const group = stack.splice(stack.indexOf(file));
    if (group.length > 1) found.push(group);
  }
  for (const file of graph.keys()) if (!order.has(file)) visit(file);
  return found;
}

describe("import circles in lib", () => {
  const files = readdirSync(join(root, "lib"), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"))
    .map((name) => join(root, "lib", name));
  const graph = new Map(files.map((file) => [file, importsOf(file)]));
  const moduleOf = (file: string) =>
    relative(join(root, "lib"), file).split(sep)[0];

  it("never join two modules", () => {
    const joined = circles(graph)
      .map((group) => [...new Set(group.map(moduleOf))].sort())
      .filter((modules) => modules.length > 1);
    expect(joined).toEqual([]);
  }, 60_000);
});
