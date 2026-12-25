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
    "flags.ts resolveFlag and loadCard for sale documents",
    "a sale's submission saved before the sale can return",
    "record-dispatch.ts cancellations, the sale builders, attach-file.ts",
  ],
  credit_note: [
    "flags.ts resolveFlag and loadCard for sale documents",
    "record-dispatch.ts cancellations, the sale builders, attach-file.ts",
  ],
  bill: [
    "flags.ts resolveFlag, use_source and the suggestion actions on bills",
    "listExpenseIssueKinds",
    "insertKeyedDraft, insertAndLinkWaiting, the VAT fill, vat-stated.ts, document-fetch",
  ],
  supplier_credit: [
    "flags.ts resolveFlag, use_source and the suggestion actions on bills",
    "listExpenseIssueKinds",
    "insertKeyedDraft, insertAndLinkWaiting, the VAT fill, vat-stated.ts, document-fetch",
  ],
};

/** The files whose text names `column` and never `documentId` / `document_id`. */
export function readersWithoutDocumentId(
  files: { path: string; text: string }[],
  column: RegExp,
): string[] {
  return files
    .filter(
      (f) => column.test(f.text) && !/documentId|document_id/.test(f.text),
    )
    .map((f) => f.path)
    .sort();
}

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
