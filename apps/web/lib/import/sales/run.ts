import type { Db } from "@opentab/db";
import { DocumentConflictError } from "@/lib/books";
import { createLogger } from "@/lib/logging";
import { buildErrorCsv, describeDbError } from "../core/runner";
import type { ImportRunResult, RowResult } from "../core/types";
import {
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
  type ContactIndex,
} from "./contacts";
import { groupSaleRows, type SaleGroup } from "./group";
import { saleImportKey, type SaleKind } from "./input";
import { saleRefusal } from "./refusal";
import {
  addNumber,
  loadNumberIndex,
  writeSale,
  type NumberIndex,
  type SaleWritten,
} from "./write";

const log = createLogger("import:sales");

/**
 * Opens one transaction inside the organisation (inOrg of lib/tenancy). The
 * import calls it once for its first reads and once per document, so each
 * document commits on its own.
 */
export type OrgWork = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

export interface SalesImport {
  orgId: string;
  kind: SaleKind;
  // Validated, settled; resolveRates gave them __exchangeRate, currencyCode.
  rows: RowResult<Record<string, unknown>>[];
  // Row n of the file is fileRows[n - 2].
  fileRows: Record<string, string>[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
  // Texts of the "import" messages.
  t: (key: string, values?: Record<string, string>) => string;
}

interface ErrorRow {
  rowNumber: number;
  messages: string[];
  raw: Record<string, string>;
}

// Driver codes starting with CONNECT/ECONN/EHOST, plus the Node network errors EPIPE, ETIMEDOUT, ENOTFOUND, EAI_AGAIN and ENETUNREACH.
const CONNECTION_CODES =
  /^(?:CONNECT|ECONN|EHOST)|^(?:EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH)$/;

/**
 * Whether the run stops on this error code. A driver connection code hits
 * every document, so the run stops; a SQLSTATE outside class 54 does too.
 * An error without a code, one of our own codes (ERR_INVALID_ARG_TYPE,
 * UNDEFINED_VALUE) and SQLSTATE class 54 are a fault of our code on this
 * one document.
 */
function stopsRun(code: string | undefined): boolean {
  if (code === undefined) return false;
  if (CONNECTION_CODES.test(code)) return true;
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return !code.startsWith("54");
}

/** Writes one group in its own transaction, retrying once on a duplicate. */
async function writeOne(
  work: OrgWork,
  input: SalesImport,
  index: ContactIndex,
  numbers: NumberIndex,
  invoices: NumberIndex,
  group: SaleGroup,
  key: string,
  errors: ErrorRow[],
): Promise<"created" | "exists" | "refused" | "stop"> {
  const write = (tx: Db) =>
    writeSale(tx, {
      orgId: input.orgId,
      kind: input.kind,
      group,
      key,
      exchangeRate: String(group.header.__exchangeRate),
      rateBase: group.header.__rateBase
        ? String(group.header.__rateBase)
        : undefined,
      pricesIncludeTax: input.pricesIncludeTax,
      createContacts: input.createContacts,
      index,
      numbers,
      invoices,
    });
  const refuseGroup = (message: string): "refused" => {
    for (const rowNumber of group.rowNumbers)
      errors.push({
        rowNumber,
        messages: [message],
        raw: input.fileRows[rowNumber - 2] ?? {},
      });
    return "refused";
  };
  // An error without a database code is a fault of our code on this one
  // document; other codes hit every document, so the run stops. A second
  // 40001 or 40P01 also stops the run and keeps the counts; running the file
  // again continues there.
  const fail = (e: unknown): "refused" | "stop" => {
    const refusal = saleRefusal(e, group);
    if (refusal !== null)
      return refuseGroup(input.t(refusal.key, refusal.values));
    const code = describeDbError(e).code;
    if (!stopsRun(code)) {
      log.error("import sales document failed", {
        orgId: input.orgId,
        kind: input.kind,
        name: (e as Error).name,
        code,
      });
      return refuseGroup(input.t("errorDocumentFailed", {}));
    }
    log.error("import sales stopped", {
      orgId: input.orgId,
      kind: input.kind,
      name: (e as Error).name,
      code,
    });
    return "stop";
  };
  let written: SaleWritten;
  try {
    written = await work(write);
  } catch (e) {
    const duplicate =
      e instanceof DocumentConflictError && e.code === "duplicate";
    const code = describeDbError(e).code;
    if (!duplicate && code !== "40001" && code !== "40P01") return fail(e);
    try {
      if (duplicate) {
        numbers.clear();
        for (const [n, saved] of await work((db) =>
          loadNumberIndex(db, input.orgId, input.kind),
        ))
          numbers.set(n, saved);
      }
      written = await work(write);
    } catch (retry) {
      return fail(retry);
    }
  }
  if (written.added) indexContact(index, written.added);
  const saved = written.saved;
  if (saved) addNumber(numbers, saved);
  return written.outcome;
}

/** Imports a whole file of invoices or credit notes one document per transaction, so a refused one does not undo the others. */
export async function importSales(
  work: OrgWork,
  input: SalesImport,
): Promise<
  ImportRunResult & { stoppedAtRow: number | null; existingDraftRows: number[] }
> {
  const { orgId, kind } = input;
  const errors: ErrorRow[] = [];
  const kept: { rowNumber: number; data: Record<string, unknown> }[] = [];
  for (const row of input.rows) {
    if (row.kind === "blocked") {
      const { rowNumber, messages, raw } = row;
      errors.push({ rowNumber, messages, raw });
    } else kept.push(row);
  }
  const noInvoices: NumberIndex = new Map();
  const { index, numbers, invoices } = await work(async (db) => ({
    index: await loadContactIndex(db, orgId),
    numbers: await loadNumberIndex(db, orgId, kind),
    invoices:
      kind === "credit_note"
        ? await loadNumberIndex(db, orgId, "invoice")
        : noInvoices,
  }));
  const clients = kept.map((row) => ({
    name: String(row.data.contactName),
    taxId: row.data.contactVatNumber as string | undefined,
  }));
  noteSeveralTaxIds(index, clients);
  const groups = groupSaleRows(
    kept,
    kind === "invoice" ? "invoiceNumber" : "creditNoteNumber",
  );
  const nthOf = new Map<string, number>();
  let created = 0,
    skippedDup = 0;
  let stoppedAtRow: number | null = null;
  const existingDraftRows: number[] = [];
  for (const group of groups) {
    const base = saleImportKey(orgId, kind, group, 0);
    const nth = nthOf.get(base) ?? 0;
    nthOf.set(base, nth + 1);
    const key = saleImportKey(orgId, kind, group, nth);
    const outcome = await writeOne(
      work,
      input,
      index,
      numbers,
      invoices,
      group,
      key,
      errors,
    );
    if (outcome === "stop") {
      stoppedAtRow = group.rowNumbers[0];
      break;
    }
    if (outcome === "created") created += 1;
    else if (outcome === "exists") {
      skippedDup += 1;
      if (group.number === null) existingDraftRows.push(...group.rowNumbers);
    }
  }
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  existingDraftRows.sort((a, b) => a - b);
  const failed = errors.length;
  const summary = {
    orgId,
    kind,
    created,
    skippedDup,
    failed,
    stopped: stoppedAtRow !== null,
  };
  log.info("import sales finished", summary);
  return {
    created,
    skippedDup,
    skippedByUser: 0,
    failed,
    errorCsv: failed > 0 ? buildErrorCsv(errors) : null,
    stoppedAtRow,
    existingDraftRows,
  };
}
