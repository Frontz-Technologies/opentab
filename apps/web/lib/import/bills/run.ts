import {
  DocumentConflictError,
  InvalidContentError,
  PeriodClosedError,
} from "@/lib/books";
import { createLogger } from "@/lib/logging";
import { writeImportDocument, type OrgWork } from "../core/document-run";
import { buildErrorCsv, isRowError } from "../core/runner";
import type { ImportRunResult, RowResult } from "../core/types";
import { BillRefused, writeBill, type BillRow } from "./write";

const log = createLogger("import:bills");

export interface BillsImport {
  orgId: string;
  // Validated; resolveExpenseRows gave them __categoryId, __exchangeRate and currencyCode.
  rows: RowResult<BillRow>[];
  // Row n of the file is fileRows[n - 2].
  fileRows: Record<string, string>[];
  // Texts of the "import" messages.
  t: (key: string, values?: Record<string, string>) => string;
}

function refusalOf(e: unknown, t: BillsImport["t"]): string | null {
  if (e instanceof BillRefused) return t(e.key, e.values);
  if (e instanceof PeriodClosedError) {
    return t("errorPeriodClosed", { date: e.date });
  }
  if (e instanceof InvalidContentError && e.code === "supplier_required") {
    return t("errorSupplierRequired");
  }
  const refused =
    e instanceof DocumentConflictError ||
    e instanceof InvalidContentError ||
    isRowError(e);
  return refused ? t("errorRowRefused") : null;
}

/** Imports a file of bills one per transaction, so a refused row does not undo the others. */
export async function importBills(
  work: OrgWork,
  input: BillsImport,
): Promise<ImportRunResult & { stoppedAtRow: number | null }> {
  const { orgId, t } = input;
  const errors: {
    rowNumber: number;
    messages: string[];
    raw: Record<string, string>;
  }[] = [];
  let created = 0;
  let skippedDup = 0;
  let stoppedAtRow: number | null = null;
  for (const row of input.rows) {
    const { rowNumber } = row;
    if (row.kind === "blocked") {
      errors.push({ rowNumber, messages: row.messages, raw: row.raw });
      continue;
    }
    const done = await writeImportDocument({
      work,
      write: (tx) => writeBill(tx, orgId, row.data, row.idempotencyKey),
      refusal: (e) => refusalOf(e, t),
      failed: t("errorDocumentFailed"),
      context: { orgId, kind: "bill" },
    });
    if (done.kind === "stop") {
      stoppedAtRow = rowNumber;
      break;
    }
    if (done.kind === "refused") {
      const raw = input.fileRows[rowNumber - 2] ?? {};
      errors.push({ rowNumber, messages: [done.message], raw });
    } else if (done.value === "created") created += 1;
    else skippedDup += 1;
  }
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  const failed = errors.length;
  log.info("import bills finished", {
    orgId,
    created,
    skippedDup,
    failed,
    stopped: stoppedAtRow !== null,
  });
  return {
    created,
    skippedDup,
    skippedByUser: 0,
    failed,
    errorCsv: failed > 0 ? buildErrorCsv(errors) : null,
    stoppedAtRow,
  };
}
