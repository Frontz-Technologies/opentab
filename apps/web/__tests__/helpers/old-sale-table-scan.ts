import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/** The five old sale table names in TypeScript. */
const TS_NAMES =
  "invoices|invoiceItems|creditNotes|creditNoteItems|invoiceAttachments";

const TS_NAMES_RE = new RegExp(`\\b(?:${TS_NAMES})\\b`);
const SEQUENCE_RE = /\binvoiceSequences\b/;

/**
 * The raw SQL of a read of an old table. Exactly this regex, no `i` flag:
 * only the listed lowercase and uppercase verb forms count.
 */
const READ_SQL =
  /\b(?:from|join|into|update|delete from|FROM|JOIN|INTO|UPDATE|DELETE FROM)\s+(?:public\.)?"?(?:invoice|invoice_item|credit_note|credit_note_item|invoice_attachment)"?(?![\w.-])/;

/** The raw SQL of a write of an old table: only the write verbs of READ_SQL. */
const WRITE_SQL =
  /\b(?:into|update|delete from|INTO|UPDATE|DELETE FROM)\s+(?:public\.)?"?(?:invoice|invoice_item|credit_note|credit_note_item|invoice_attachment)"?(?![\w.-])/;

const SEQUENCE_SQL =
  /\b(?:from|join|into|update|delete from|FROM|JOIN|INTO|UPDATE|DELETE FROM)\s+(?:public\.)?"?invoice_number_sequence"?(?![\w.-])/;

/** One `import {...} from` or `export {...} from` clause, over several lines, `as` and `type` allowed. */
const IMPORT_FROM =
  /\b(?:import|export)\s*(?:type\s+)?\{([\s\S]*?)\}\s*from\b/g;

/** `.insert(`, `.update(`, `.delete(` with one of the five names (a `schema.` allowed) right after the open paren. */
const WRITE_CALL = new RegExp(
  `\\.(?:insert|update|delete)\\(\\s*(?:schema\\.)?(?:${TS_NAMES})\\b`,
);

/** The text text without comments: parsed and reprinted for JS and TS, comment lines dropped for sh. */
function stripComments(p: string, text: string): string {
  if (/\.(?:ts|tsx|mjs|js)$/.test(p)) {
    const source = ts.createSourceFile(p, text, ts.ScriptTarget.Latest, true);
    return ts.createPrinter({ removeComments: true }).printFile(source);
  }
  if (/\.sh$/.test(p)) {
    return text
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
  }
  return text;
}

/** Whether a name appears inside the braces of an import/export-from clause or directly after `schema.` or `db.query.`. */
function named(text: string, name: RegExp): boolean {
  if (new RegExp(`\\b(?:schema|db\\.query)\\.${name.source}`).test(text)) {
    return true;
  }
  for (const m of text.matchAll(IMPORT_FROM)) {
    if (name.test(m[1])) return true;
  }
  return false;
}

/**
 * What one source file does with the old sale tables.
 *
 * What it cannot see: a new ungated call inside a file already on a list,
 * a write through a variable, a new caller of an old function.
 */
export function scanSource(
  path: string,
  text: string,
): { uses: boolean; writes: boolean; sequence: boolean } {
  const code = stripComments(path, text);
  return {
    uses: named(code, TS_NAMES_RE) || READ_SQL.test(code),
    writes: WRITE_CALL.test(code) || WRITE_SQL.test(code),
    sequence: named(code, SEQUENCE_RE) || SEQUENCE_SQL.test(code),
  };
}

const ROOTS = [
  "apps/web/lib",
  "apps/web/app",
  "apps/web/components",
  "scripts",
  "packages/db/src",
];
const WORKER = "apps/web/worker.ts";
const EXT = /\.(?:ts|tsx|mjs|js|sh)$/;

/**
 * Every source file that may touch the old sale tables, with its text.
 * Paths are relative to repoRoot with forward slashes.
 */
export function oldTableSources(
  repoRoot: string,
): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const skipDir = (rootRel: string, name: string) =>
    name === "node_modules" ||
    name === "__tests__" ||
    name === "migrations" ||
    (rootRel === "packages/db/src" && name === "schema");
  const walk = (relDir: string) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, relDir), {
      withFileTypes: true,
    })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skipDir(relDir, entry.name)) walk(rel);
      } else if (EXT.test(entry.name) && !/\.test\./.test(entry.name)) {
        out.push({
          path: rel,
          text: fs.readFileSync(path.join(repoRoot, rel), "utf8"),
        });
      }
    }
  };
  for (const root of ROOTS) walk(root);
  out.push({
    path: WORKER,
    text: fs.readFileSync(path.join(repoRoot, WORKER), "utf8"),
  });
  return out;
}
