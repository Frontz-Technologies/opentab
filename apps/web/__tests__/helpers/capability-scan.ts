import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { WEB_ROOT } from "./server-actions";

/** Source text of every code file of the web app, by path from apps/web. */
export type Tree = Record<string, string>;

const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Every .ts and .tsx file under apps/web except tests and build output. */
export function readTree(root = WEB_ROOT): Tree {
  const tree: Tree = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && entry.name !== "__tests__") {
          walk(full);
        }
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        tree[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return tree;
}

const parse = (file: string, source: string) =>
  ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

const isDirective = (s: ts.Statement, text: string) =>
  ts.isExpressionStatement(s) &&
  ts.isStringLiteral(s.expression) &&
  s.expression.text === text;

/** What a check needs to know about one file. */
export interface FileFacts {
  /** The file is a "use server" file (directive before any code). */
  useServer: boolean;
  /** Functions that carry their own "use server" directive. */
  inlineDirectives: number;
  /** Specifiers of import() and require() calls; "<computed>" if not a literal. */
  dynamicImports: string[];
  /** Modules of value imports and re-exports ("export from X"). */
  valueImports: string[];
  /** Imported value names by module; "*" for a default or namespace import. */
  importedNames: Record<string, string[]>;
  /** Names a file exports as values. */
  exports: string[];
}

export function factsOf(file: string, source: string): FileFacts {
  const sf = parse(file, source);
  const facts: FileFacts = {
    useServer: false,
    inlineDirectives: 0,
    dynamicImports: [],
    valueImports: [],
    importedNames: {},
    exports: [],
  };
  for (const s of sf.statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) {
      break;
    }
    if (isDirective(s, "use server")) facts.useServer = true;
  }

  const addNames = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) facts.exports.push(name.text);
    else
      for (const e of name.elements)
        if (!ts.isOmittedExpression(e)) addNames(e.name);
  };
  const isExported = (n: ts.Node) =>
    ts.canHaveModifiers(n) &&
    ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const onlyTypes =
        clause?.isTypeOnly ||
        (!clause?.name &&
          named &&
          ts.isNamedImports(named) &&
          named.elements.every((e) => e.isTypeOnly));
      if (!onlyTypes) {
        const module = (node.moduleSpecifier as ts.StringLiteral).text;
        facts.valueImports.push(module);
        const names = (facts.importedNames[module] ??= []);
        if (clause?.name || (named && ts.isNamespaceImport(named))) {
          names.push("*");
        }
        if (named && ts.isNamedImports(named)) {
          for (const e of named.elements) {
            if (!e.isTypeOnly) names.push((e.propertyName ?? e.name).text);
          }
        }
      }
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly) {
        facts.valueImports.push(
          `export from ${(node.moduleSpecifier as ts.StringLiteral).text}`,
        );
      }
      if (
        !node.isTypeOnly &&
        node.exportClause &&
        ts.isNamedExports(node.exportClause)
      ) {
        for (const e of node.exportClause.elements) {
          if (!e.isTypeOnly) facts.exports.push(e.name.text);
        }
      }
    } else if (ts.isVariableStatement(node) && isExported(node)) {
      for (const d of node.declarationList.declarations) addNames(d.name);
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      isExported(node) &&
      node.name
    ) {
      facts.exports.push(node.name.text);
    }
  }

  const visit = (node: ts.Node) => {
    if (
      ts.isFunctionLike(node) &&
      "body" in node &&
      node.body &&
      ts.isBlock(node.body)
    ) {
      for (const s of node.body.statements) {
        if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression))
          break;
        if (isDirective(s, "use server")) facts.inlineDirectives++;
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isImport || isRequire) {
        const arg = node.arguments[0];
        facts.dynamicImports.push(
          arg && ts.isStringLiteralLike(arg) ? arg.text : "<computed>",
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return facts;
}

/** The write methods (POST, PUT, ...) a route file exports. */
export function writeMethodsOf(facts: FileFacts): string[] {
  return facts.exports.filter((e) => WRITE_METHODS.has(e));
}

/** The lists the coverage check is made against. */
export interface CoverageLists {
  /** Files that are never capabilities, with the reason. */
  exempt: Record<string, string>;
  /** Modules a moved file may import values from. */
  allowedImports: string[];
  /** Exempt files that still may not import the shared db. */
  noSharedDb: string[];
}

const SHARED_DB = "@/lib/db";
const AI_TOOLS = "lib/ai/tools/";
/** The rules of the books a tool may use; every other value may write. */
const BOOKS_RULES = new Set(["defaultDueDate", "firstNonPositiveQuantity"]);

const ROUTE = /(^|\/)route\.tsx?$/;

/** What is wrong with the tree, as one line each; empty when it holds. */
export function coverageProblems(tree: Tree, lists: CoverageLists): string[] {
  const problems: string[] = [];
  const listed = new Set(Object.keys(lists.exempt));
  const facts = Object.fromEntries(
    Object.entries(tree).map(([f, src]) => [f, factsOf(f, src)]),
  );

  for (const [file, f] of Object.entries(facts)) {
    if (f.inlineDirectives > 0) {
      problems.push(`${file}: inline "use server" (move it into a capability)`);
    }
    const isTool = file.startsWith(AI_TOOLS);
    if (
      (isTool || lists.noSharedDb.includes(file)) &&
      f.valueImports.includes(SHARED_DB)
    ) {
      problems.push(`${file}: imports the shared db`);
    }
    if (isTool) {
      for (const name of f.importedNames["@/lib/books"] ?? []) {
        if (!BOOKS_RULES.has(name)) {
          problems.push(`${file}: imports ${name} of @/lib/books`);
        }
      }
    }
    const writes = ROUTE.test(file) ? writeMethodsOf(f) : [];
    const isAction = f.useServer || writes.length > 0;
    if (!isAction || listed.has(file)) continue;
    // A moved file is a thin wrapper: nothing but the capability layer.
    for (const m of f.valueImports) {
      if (!lists.allowedImports.includes(m)) {
        problems.push(`${file}: value import of ${m}`);
      }
    }
    for (const m of f.dynamicImports) {
      problems.push(`${file}: dynamic import of ${m}`);
    }
  }

  for (const file of listed) {
    if (!(file in tree)) problems.push(`${file}: listed but missing`);
  }

  return problems;
}
