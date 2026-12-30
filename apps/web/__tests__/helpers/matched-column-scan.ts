import fs from "node:fs";
import path from "node:path";
import type { Kind } from "@/lib/books";

/** The expense id of a source record, and the kinds of `document` that replace it. */
export const OLD_COLUMNS: Record<string, { pattern: RegExp; kinds: Kind[] }> = {
  matched_expense_id: {
    pattern: /matchedExpenseId|matched_expense_id/,
    kinds: ["bill", "supplier_credit"],
  },
};

/**
 * Readers the text scan cannot see, because they hold the expense in a flag or
 * card (`expenseId`) or are written in another form. Each entry is a duty of
 * the step that offers the kind; an entry leaves the list in the PR that
 * converts it.
 */
export const PENDING_CONVERSION: Partial<Record<Kind, string[]>> = {};

/** Lines on each side of an old column within which `document_id` must appear. */
const NEAR = 10;

/** Duties every kind shares, beside the lists below. */
export const SHARED_DUTIES: string[] = [];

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
 * Readers of the old column that have no `document_id` beside them today and
 * no twin on `document` yet: a duty of the step that offers the kinds of that
 * column. `documents-surface-guard.repo.test.ts` fails for a new reader and
 * for an entry that is no longer one.
 */
export const UNCONVERTED_READERS: Record<string, string[]> = {
  matched_expense_id: [],
};

/**
 * Readers that serve only the old expense rows: a bill takes another path,
 * named beside each. They block no kind and go with the expense table. The
 * list only shrinks.
 */
export const OLD_PATH_READERS: Record<string, string[]> = {
  matched_expense_id: [
    // hasLinkedSource reads document_id.
    "lib/documents/amount-lock.ts",
    // Cards of a bill take bill-source.ts.
    "lib/documents/apply-source.ts",
    "lib/documents/source-overwrite.ts",
    // isBill, then linkDocumentToBill.
    "lib/documents/apply.ts",
    "lib/documents/link.ts",
    // billAmounts of the bills the cards name.
    "lib/documents/describe-exceptions.ts",
    // Two bills merge (flags.ts).
    "lib/documents/suggest.ts",
    // document-issues.ts has its own condition for bills.
    "lib/documents/vat-stated.ts",
  ],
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
