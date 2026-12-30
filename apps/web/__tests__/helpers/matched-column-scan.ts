import fs from "node:fs";
import path from "node:path";
import type { Kind } from "@/lib/books";

/** The old id columns of a source record and the kinds of `document` that replace each. */
export const OLD_COLUMNS: Record<string, { pattern: RegExp; kinds: Kind[] }> = {
  matched_expense_id: {
    pattern: /matchedExpenseId|matched_expense_id/,
    kinds: ["bill", "supplier_credit"],
  },
  matched_invoice_id: {
    pattern: /matchedInvoiceId|matched_invoice_id/,
    kinds: ["invoice"],
  },
  matched_credit_note_id: {
    pattern: /matchedCreditNoteId|matched_credit_note_id/,
    kinds: ["credit_note"],
  },
};

/**
 * Readers the text scan cannot see, because they hold the old target in a
 * flag or card (`expenseId`, `invoiceId`) or are written in another form. Each
 * entry is a duty of the step that opens the kind; an entry leaves the list in
 * the PR that converts it.
 */
export const PENDING_CONVERSION: Partial<Record<Kind, string[]>> = {
  invoice: [
    "lib/books calls delete-hook.ts on void, delete and restore: a mail copy without UID is not booked again after a void; a restore makes the link and the amount lock active again",
    "flags.ts resolveFlag and loadCard for sale documents",
    "a sale's submission saved before the sale can return",
    "record-dispatch.ts cancellations, the sale builders, attach-file.ts",
  ],
  credit_note: [
    "lib/books calls delete-hook.ts on void, delete and restore: a mail copy without UID is not booked again after a void; a restore makes the link and the amount lock active again",
    "flags.ts resolveFlag and loadCard for sale documents",
    "record-dispatch.ts cancellations, the sale builders, attach-file.ts",
  ],
  bill: [
    "lib/books calls delete-hook.ts on void, delete and restore: a mail copy without UID is not booked again after a void; a restore makes the link and the amount lock active again",
    "flags.ts resolveFlag, use_source and the suggestion actions on bills",
    "listExpenseIssueKinds",
    "insertKeyedDraft, insertAndLinkWaiting, the VAT fill, vat-stated.ts, document-fetch",
  ],
  supplier_credit: [
    "lib/books calls delete-hook.ts on void, delete and restore: a mail copy without UID is not booked again after a void; a restore makes the link and the amount lock active again",
    "flags.ts resolveFlag, use_source and the suggestion actions on bills",
    "listExpenseIssueKinds",
    "insertKeyedDraft, insertAndLinkWaiting, the VAT fill, vat-stated.ts, document-fetch",
  ],
};

/** Lines on each side of an old column within which `document_id` must appear. */
const NEAR = 10;

/** Duties every kind shares, beside the lists below. */
export const SHARED_DUTIES = [
  "inbound_document has no counterparty country: a party outside the EU, GB and XI is keyed as the organisation's own country on the record but with its country on the document, so the two never meet; add the column, fill it in the myDATA mapper and key the three writers and loadWaiting with it (a migration, D2a and E2)",
];

/**
 * The files where some line names `column` and no line within `NEAR` lines of
 * it names `documentId` / `document_id`. A mention elsewhere in the file (a
 * flag's own column, an unrelated variable) does not count as converted.
 */
export function readersWithoutDocumentId(
  files: { path: string; text: string }[],
  column: RegExp,
): string[] {
  return files
    .filter((f) => {
      const lines = f.text.split("\n");
      return lines.some(
        (line, i) =>
          column.test(line) &&
          !/documentId|document_id/.test(
            lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).join("\n"),
          ),
      );
    })
    .map((f) => f.path)
    .sort();
}

/**
 * Readers of each old column that have no `document_id` beside them today.
 * Each is a duty of the step that opens the kinds of that column: it converts
 * the reader, or decides in its PR that the old column is right there, and
 * moves the entry to `OLD_COLUMN_IS_RIGHT` with its reason. The list only
 * shrinks: `documents-read-gate-guard.test.ts` fails for a new reader and for
 * an entry that is no longer one.
 */
export const UNCONVERTED_READERS: Record<string, string[]> = {
  matched_expense_id: [
    "lib/documents/amount-lock.ts",
    "lib/documents/apply-source.ts",
    "lib/documents/apply.ts",
    "lib/documents/card-target.ts",
    "lib/documents/describe-exceptions.ts",
    "lib/documents/flags.ts",
    "lib/documents/link.ts",
    "lib/documents/reconcile.ts",
    "lib/documents/source-overwrite.ts",
    "lib/documents/suggest.ts",
    "lib/documents/vat-stated.ts",
    "lib/expenses/expense-files.ts",
  ],
  matched_invoice_id: [],
  matched_credit_note_id: [],
};

/** Readers of an old column, without `document_id` beside it, where that is right: column, file, why. */
export const OLD_COLUMN_IS_RIGHT: Record<string, Record<string, string>> = {
  matched_invoice_id: {
    "lib/country/providers/gr/integrations/mydata/inbound/credit-builder.ts":
      "old path only, record-dispatch.ts does not call it for a kind in the gate",
    "lib/documents/card-target.ts":
      "linkedToDocuments fills the slot from document_id first",
    "lib/documents/describe-exceptions.ts":
      "linkedToDocuments fills the slot from document_id first",
    "lib/documents/flags.ts": "the buttons use only direction and expense",
    "lib/documents/link.ts":
      "old path; linkRowToSaleDocument writes document_id",
    "lib/documents/reconcile.ts":
      "cancelledTargets and sourceIds read document_id in the same function chain",
  },
  matched_credit_note_id: {
    "lib/documents/card-target.ts":
      "linkedToDocuments fills the slot from document_id first",
    "lib/documents/describe-exceptions.ts":
      "linkedToDocuments fills the slot from document_id first",
    "lib/documents/flags.ts": "the buttons use only direction and expense",
    "lib/documents/link.ts":
      "old path; linkRowToSaleDocument writes document_id",
    "lib/documents/reconcile.ts":
      "cancelledTargets and sourceIds read document_id in the same function chain",
  },
};

/** Every non-test source file under `roots` (relative to apps/web), with its text. */
export function sourceFiles(
  webDir: string,
  roots = ["lib", "app", "components"],
): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "__tests__") {
          walk(full);
        }
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !/\.test\./.test(entry.name)
      ) {
        out.push({
          path: path.relative(webDir, full).replaceAll("\\", "/"),
          text: fs.readFileSync(full, "utf8"),
        });
      }
    }
  };
  for (const root of roots) walk(path.join(webDir, root));
  return out;
}
