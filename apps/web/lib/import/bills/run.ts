import {
  DocumentConflictError,
  InvalidContentError,
  PeriodClosedError,
} from "@/lib/books";
import { createLogger } from "@/lib/logging";
import { writeImportDocument, type OrgWork } from "../core/document-run";
import { isRowError } from "../core/runner";
import type {
  ImportMessage,
  ImportRunResult,
  RefusedRow,
  RowResult,
} from "../core/types";
import { BillRefused, writeBill, type BillRow } from "./write";

const log = createLogger("import:bills");

interface BillsImport {
  orgId: string;
  // Validated; resolveExpenseRows gave them __categoryId, __exchangeRate and currencyCode.
  rows: RowResult<BillRow>[];
  // Row n of the file is fileRows[n - 2].
  fileRows: Record<string, string>[];
}

function refusalOf(e: unknown): ImportMessage | null {
  if (e instanceof BillRefused) return { key: e.key, values: e.values };
  if (e instanceof PeriodClosedError) {
    return { key: "errorPeriodClosed", values: { date: e.date } };
  }
  if (e instanceof InvalidContentError && e.code === "supplier_required") {
    return { key: "errorSupplierRequired" };
  }
  const refused =
    e instanceof DocumentConflictError ||
    e instanceof InvalidContentError ||
    isRowError(e);
  return refused ? { key: "errorRowRefused" } : null;
}

/** Imports a file of bills one per transaction, so a refused row does not undo the others. */
export async function importBills(
  work: OrgWork,
  input: BillsImport,
): Promise<ImportRunResult & { stoppedAtRow: number | null }> {
  const { orgId } = input;
  const refused: RefusedRow[] = [];
  let created = 0;
  let skippedDup = 0;
  let stoppedAtRow: number | null = null;
  for (const row of input.rows) {
    const { rowNumber } = row;
    if (row.kind === "blocked") {
      refused.push({ row: rowNumber, cells: row.raw, messages: row.messages });
      continue;
    }
    const done = await writeImportDocument({
      work,
      write: (tx) => writeBill(tx, orgId, row.data, row.idempotencyKey),
      refusal: refusalOf,
      context: { orgId, kind: "bill" },
    });
    if (done.kind === "stop") {
      stoppedAtRow = rowNumber;
      break;
    }
    if (done.kind === "refused") {
      const cells = input.fileRows[rowNumber - 2] ?? {};
      refused.push({ row: rowNumber, cells, messages: [done.message] });
    } else if (done.value === "created") created += 1;
    else skippedDup += 1;
  }
  refused.sort((a, b) => a.row - b.row);
  const failed = refused.length;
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
    refused,
    stoppedAtRow,
  };
}
