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

/** The namespace names of `import * as <name> from "@opentab/db"` or `"@opentab/db/schema"`. */
function namespaceNames(text: string): string[] {
  const IMPORT_NS =
    /\bimport\s+\*\s+as\s+([\w$]+)\s+from\s+"@opentab\/db(?:\/schema)?"/g;
  return [...new Set([...text.matchAll(IMPORT_NS)].map((m) => m[1]))];
}

/** `.insert(`, `.update(`, `.delete(` with one of the five names (a `schema.` or a namespace import name allowed) right after the open paren. */
function writeCall(code: string, names: string): boolean {
  return new RegExp(
    `\\.(?:insert|update|delete)\\(\\s*(?:${names}\\.)?(?:${TS_NAMES})\\b`,
  ).test(code);
}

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

/** Whether a name appears inside the braces of an import/export-from clause, directly after `schema.` or a namespace import of the db schema, or as `<variable>.query.<name>`. */
function named(text: string, name: RegExp): boolean {
  const prefixes = ["schema", ...namespaceNames(text)].join("|");
  if (
    new RegExp(`\\b(?:${prefixes}|[\\w$]+\\.query)\\.${name.source}`).test(text)
  ) {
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
 * a write through a variable, a new caller of an old function, a table after
 * a comma in raw SQL ("from contact, invoice").
 */
export function scanSource(
  path: string,
  text: string,
): { uses: boolean; writes: boolean; sequence: boolean } {
  const code = stripComments(path, text);
  const prefixes = ["schema", ...namespaceNames(code)].join("|");
  return {
    uses: named(code, TS_NAMES_RE) || READ_SQL.test(code),
    writes: writeCall(code, prefixes) || WRITE_SQL.test(code),
    sequence: named(code, SEQUENCE_RE) || SEQUENCE_SQL.test(code),
  };
}

/**
 * Every file that reads or writes an old sale table. A file leaves this list
 * when its old code goes; a new file must not join it.
 */
export const OLD_SALE_TABLE_USERS = [
  "apps/web/app/(app)/credit-notes/[id]/page.tsx",
  "apps/web/app/(app)/credit-notes/[id]/submission-error.tsx",
  "apps/web/app/(app)/credit-notes/actions.ts",
  "apps/web/app/(app)/credit-notes/new/page.tsx",
  "apps/web/app/(app)/credit-notes/page.tsx",
  "apps/web/app/(app)/import/[entity]/actions.ts",
  "apps/web/app/(app)/invoices/[id]/page.tsx",
  "apps/web/app/(app)/invoices/actions.ts",
  "apps/web/app/(app)/invoices/overdue-where.ts",
  "apps/web/app/(app)/invoices/page.tsx",
  "apps/web/app/(app)/quotes/actions.ts",
  "apps/web/app/api/credit-notes/[id]/activity.csv/route.ts",
  "apps/web/app/api/invoices/[id]/activity.csv/route.ts",
  "apps/web/lib/accountant-package/checklist.ts",
  "apps/web/lib/accountant-package/collect-documents.ts",
  "apps/web/lib/capabilities/areas/insights/count-open-flags.ts",
  "apps/web/lib/country/external-invoice-refusal.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/bulk-history.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/credit-builder.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/issued-builder.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/mark-paid.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/record-dispatch.ts",
  "apps/web/lib/country/submission-target.ts",
  "apps/web/lib/country/submit-credit-note.ts",
  "apps/web/lib/country/submit-invoice.ts",
  "apps/web/lib/demo/business-rows.ts",
  "apps/web/lib/demo/populate.ts",
  "apps/web/lib/documents/amount-lock.ts",
  "apps/web/lib/documents/attach-file.ts",
  "apps/web/lib/documents/create-flag.ts",
  "apps/web/lib/documents/describe-exceptions.ts",
  "apps/web/lib/documents/exceptions.ts",
  "apps/web/lib/documents/flags.ts",
  "apps/web/lib/documents/link.ts",
  "apps/web/lib/documents/list-filters.ts",
  "apps/web/lib/documents/list.ts",
  "apps/web/lib/documents/reconcile.ts",
  "apps/web/lib/documents/sale-candidates.ts",
  "apps/web/lib/documents/search.ts",
  "apps/web/lib/documents/stage.ts",
  "apps/web/lib/entities/credit-note.ts",
  "apps/web/lib/entities/invoice.ts",
  "apps/web/lib/expenses/expense-files.ts",
  "apps/web/lib/invoicing/assign-document-number.ts",
  "apps/web/lib/invoicing/credit-cap.ts",
  "apps/web/lib/invoicing/delete-credit-note.ts",
  "apps/web/lib/invoicing/draft-invoices.ts",
  "apps/web/lib/invoicing/invoice-credit.ts",
  "apps/web/lib/invoicing/is-external-parent.ts",
  "apps/web/lib/invoicing/mark-paid.ts",
  "apps/web/lib/invoicing/render-credit-note-pdf.ts",
  "apps/web/lib/invoicing/render-invoice-pdf.ts",
  "apps/web/lib/invoicing/transition-credit-note.ts",
  "apps/web/lib/jobs/backup/recovery.ts",
  "apps/web/lib/reports/input-vat.ts",
  "apps/web/lib/reports/queries.ts",
  "apps/web/lib/reports/sql.ts",
  "apps/web/lib/reports/vat-status.ts",
  "apps/web/lib/security/assert-same-org.ts",
  "scripts/backup-qa/records.ts",
  "scripts/backup-qa/stack.sh",
];

/**
 * Every file that writes an old sale table. A file leaves this list when its
 * old write goes; a new file must not join it.
 */
export const OLD_SALE_TABLE_WRITERS = [
  "apps/web/app/(app)/credit-notes/actions.ts",
  "apps/web/app/(app)/import/[entity]/actions.ts",
  "apps/web/app/(app)/invoices/actions.ts",
  "apps/web/app/(app)/quotes/actions.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/credit-builder.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/issued-builder.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/mark-paid.ts",
  "apps/web/lib/country/providers/gr/integrations/mydata/inbound/record-dispatch.ts",
  "apps/web/lib/demo/populate.ts",
  "apps/web/lib/documents/attach-file.ts",
  "apps/web/lib/invoicing/delete-credit-note.ts",
  "apps/web/lib/invoicing/draft-invoices.ts",
  "apps/web/lib/invoicing/transition-credit-note.ts",
  "scripts/backup-qa/records.ts",
  "scripts/backup-qa/stack.sh",
];

/**
 * Every file that touches invoice_number_sequence. A file leaves this list
 * when its old code goes; a new file must not join it.
 */
export const OLD_INVOICE_SEQUENCE_USERS = [
  "apps/web/app/(app)/settings/numbering/page.tsx",
  "apps/web/lib/capabilities/areas/invoice-numbering.ts",
  "apps/web/lib/demo/populate.ts",
  "apps/web/lib/entities/invoice-sequence.ts",
  "apps/web/lib/sequences/sequence-numbers.ts",
];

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
