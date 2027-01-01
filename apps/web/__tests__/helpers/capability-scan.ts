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
  /** The file has an `export * from`, so its exports cannot be listed. */
  exportsAll: boolean;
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
    exportsAll: false,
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
        const from = (node.moduleSpecifier as ts.StringLiteral).text;
        facts.valueImports.push(from);
        const names = (facts.importedNames[from] ??= []);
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
      if (!node.isTypeOnly && !node.exportClause) facts.exportsAll = true;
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

/** Why a file is no capability, and the exports it is excused for. */
export interface Exemption {
  reason: string;
  /** For a route only its write methods; for any other file every value. */
  exports: string[];
}

/** The lists the coverage check is made against. */
export interface CoverageLists {
  /** Files that are never capabilities: why, and all they may export. */
  exempt: Record<string, Exemption>;
  /** Modules a moved file may import values from. */
  allowedImports: string[];
  /** Exempt files that still may not import the shared db. */
  noSharedDb: string[];
}

const SHARED_DB = "@/lib/db";
const AI_TOOLS = "lib/assistant/tools/";
const BOOKS = "@/lib/books";
/** The rules of the books a tool may use; every other value may write. */
const BOOKS_RULES = new Set(["defaultDueDate", "firstNonPositiveQuantity"]);

const ROUTE = /(^|\/)route\.tsx?$/;

/** An assistant tool takes the rules of the books, by name, from its index. */
function booksProblems(file: string, f: FileFacts): string[] {
  const inBooks = (m: string) => m.startsWith(`${BOOKS}/`);
  const problems: string[] = [];
  for (const m of f.valueImports) {
    if (m === `export from ${BOOKS}`) {
      problems.push(`${file}: re-exports ${BOOKS}`);
    }
    const from = m.replace(/^export from /, "");
    if (inBooks(from)) problems.push(`${file}: imports inside ${from}`);
  }
  for (const m of f.dynamicImports) {
    if (m === BOOKS || inBooks(m)) {
      problems.push(`${file}: dynamic import of ${m}`);
    }
  }
  for (const name of f.importedNames[BOOKS] ?? []) {
    if (!BOOKS_RULES.has(name)) {
      problems.push(`${file}: imports ${name} of ${BOOKS}`);
    }
  }
  return problems;
}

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
    const reached = [
      ...f.valueImports.map((m) => m.replace(/^export from /, "")),
      ...f.dynamicImports,
    ];
    if (
      (isTool || lists.noSharedDb.includes(file)) &&
      reached.includes(SHARED_DB)
    ) {
      problems.push(`${file}: imports the shared db`);
    }
    if (isTool) problems.push(...booksProblems(file, f));
    if (ROUTE.test(file) && f.exportsAll) {
      problems.push(`${file}: export * (name what it exports)`);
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

  for (const [file, { exports }] of Object.entries(lists.exempt)) {
    const f = facts[file];
    if (!f) {
      problems.push(`${file}: listed but missing`);
      continue;
    }
    const found = ROUTE.test(file) ? writeMethodsOf(f) : f.exports;
    for (const name of found) {
      if (!exports.includes(name)) {
        problems.push(`${file}#${name}: not among its exempt exports`);
      }
    }
    for (const name of exports) {
      if (!found.includes(name)) {
        problems.push(`${file}#${name}: exempt but not exported`);
      }
    }
  }

  return problems;
}

/** What a queue's processor does: run a command, or a write no command covers. */
export type QueueUse =
  | { command: string }
  /** Why its writes are technical, not writes to the books. */
  | { technical: string }
  /** It books without a command; `bookingProblems` names where. */
  | { pending: string };

const QUEUE_WORKER = /new Worker\(\s*(?:QUEUE\.(\w+))?/g;

/** One line per queue of the worker that the list does not describe truly. */
export function queueProblems(
  tree: Tree,
  queues: Record<string, QueueUse>,
): string[] {
  const found = [...(tree["worker.ts"] ?? "").matchAll(QUEUE_WORKER)].map(
    (m) => m[1] ?? "?",
  );
  const problems = found
    .filter((q) => !(q in queues))
    .map((q) => `${q}: a worker nobody listed`);
  for (const [queue, use] of Object.entries(queues)) {
    if (!found.includes(queue)) {
      problems.push(`${queue}: listed but the worker has no such queue`);
    } else if ("command" in use) {
      const src = tree[use.command];
      const names = src
        ? factsOf(use.command, src).importedNames["@/lib/capabilities"]
        : undefined;
      if (!names?.includes("execute")) {
        problems.push(`${queue}: ${use.command} runs no command`);
      }
    }
  }
  return problems;
}

/** The domain writes a background path could call past the capabilities. */
const BOOKING_WRITES = new Set([
  "applyTransition",
  "attachFile",
  "attachSourceFile",
  "cancelSaleDocument",
  "completeSourceRecord",
  "confirmSentCopy",
  "createBill",
  "createDocumentLink",
  "createDocumentOnce",
  "ignoreStagedSource",
  "ingestSourceRecord",
  "linkRowToSaleDocument",
  "raiseAmountMismatch",
  "recordAutomaticPayment",
  "recordPayment",
  "refreshStoredRow",
  "resumeSourceRecord",
  "voidPayment",
]);
/** Background code: `lib` but where those writes live or run in a command. */
const BACKGROUND =
  /^(worker\.ts$|lib\/(?!(books|capabilities|demo|document-files|import|inbox)\/))/;

/**
 * One line per booking write called outside its homes and not listed, and per
 * listed one that is gone.
 */
export function bookingProblems(
  tree: Tree,
  listed: Record<string, string[]>,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [file, src] of Object.entries(tree)) {
    if (!BACKGROUND.test(file)) continue;
    for (const names of Object.values(factsOf(file, src).importedNames)) {
      for (const name of names) {
        if (!BOOKING_WRITES.has(name)) continue;
        seen.add(`${file}#${name}`);
        if (!listed[file]?.includes(name)) {
          problems.push(`${file}#${name}: books outside a command`);
        }
      }
    }
  }
  for (const [file, names] of Object.entries(listed)) {
    for (const name of names) {
      if (!seen.has(`${file}#${name}`)) {
        problems.push(`${file}#${name}: listed but no longer called`);
      }
    }
  }
  return problems;
}
