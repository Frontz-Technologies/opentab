import { getTableColumns } from "drizzle-orm";
import { createLogger } from "@/lib/logging";
import { db as prodDb } from "@/lib/db";
import { numberLandedRows, pendingNumber } from "@/lib/sequences";
import type { Db } from "@opentab/db";
import type { PgTable } from "drizzle-orm/pg-core";
import type { ImporterDescriptor, ImportRunResult, RowResult } from "./types";

export { oversizedDocumentBlocker } from "./document-limits";

const log = createLogger("import:runner");

const BATCH_SIZE = 100;
type DbInstance = Db;

export interface RunImportArgs<T extends Record<string, unknown>> {
  orgId: string;
  descriptor: ImporterDescriptor<T>;
  rows: RowResult<T>[];
  skippedByUser: Set<number>;
  // Engine appends importIdempotencyKey and applies ON CONFLICT DO NOTHING to
  // partial unique (org_id, import_idempotency_key) WHERE it IS NOT NULL
  table: PgTable;
  // Builds the column-shape insert payload for one row. Engine adds
  // importIdempotencyKey on top automatically.
  buildInsert(row: T): Record<string, unknown>;
  // Fixed, already translated text for a row the database refuses.
  // Never built from the database error: that can carry other rows' values.
  rowRefusedMessage: string;
  // The parsed CSV rows (row n is at index n - 2), so a refused row keeps
  // its values in the error CSV and the user can fix it and re-upload.
  fileRows?: Record<string, string>[];
  // Assigns sequence numbers in row order; rows skipped as already imported
  // take none. Runs in the same transaction, so a refused batch returns them.
  numbering?: {
    column: string;
    next(
      exec: Parameters<Parameters<DbInstance["transaction"]>[0]>[0],
      count: number,
    ): Promise<string[]>;
  };
  // Runs in the same transaction as the insert, for the rows that landed
  // (matched to their values by idempotency key): rows of other tables that
  // belong to them.
  afterInsert?(
    exec: DbInstance,
    landed: { id: string; key: string | null }[],
    values: Record<string, unknown>[],
  ): Promise<void>;
  dbInstance?: DbInstance;
}

export interface RunImportResult extends ImportRunResult {
  // Idempotency keys of rows the database refused. Rows of one document
  // share a key: the caller must not add line items for these.
  refusedKeys: string[];
}

// Logs only code, constraint and column: message and detail hold row values.
// Drizzle can wrap the pg error in cause; postgres-js names *_name fields.
export function describeDbError(err: unknown): {
  code?: string;
  constraint?: string;
  column?: string;
} {
  type PgFields = {
    code?: string;
    constraint?: string;
    constraint_name?: string;
    column?: string;
    column_name?: string;
  };
  const e = err as PgFields;
  const cause = (err as { cause?: PgFields } | null)?.cause;
  const src = e?.code !== undefined ? e : (cause ?? {});
  return {
    code: src.code,
    constraint: src.constraint ?? src.constraint_name,
    column: src.column ?? src.column_name,
  };
}

// SQLSTATE 22 (data exception) and 23 (constraint violation) mean a bad row;
// anything else must throw so the temp CSV stays for a retry.
export function isRowError(err: unknown): boolean {
  const code = describeDbError(err).code;
  return typeof code === "string" && /^2[23]/.test(code);
}

type Insertable = { row: unknown; idempotencyKey: string; rowNumber: number };

// Document rows share a key and insert in one statement: a refused row refuses
// the whole document. Returns how many rows the insert returned, or null when
// the database refused; other errors throw.
async function insertGroupOrNull(
  insertRows: (vals: Record<string, unknown>[]) => Promise<unknown[]>,
  values: Record<string, unknown>[],
  orgId: string,
): Promise<number | null> {
  try {
    return (await insertRows(values)).length;
  } catch (err) {
    if (!isRowError(err)) throw err;
    log.warn("import document refused", { orgId, ...describeDbError(err) });
    return null;
  }
}

// Groups rows by idempotency key (first-seen order), so a document is never
// split across two batches.
function groupByKey(items: Insertable[]): Insertable[][] {
  const groups = new Map<string, Insertable[]>();
  for (const item of items) {
    const group = groups.get(item.idempotencyKey);
    if (group) group.push(item);
    else groups.set(item.idempotencyKey, [item]);
  }
  return Array.from(groups.values());
}

// About BATCH_SIZE rows per batch: documents are never split, so a batch
// can run over.
function toBatches(groups: Insertable[][]): Insertable[][][] {
  const batches: Insertable[][][] = [];
  let current: Insertable[][] = [];
  let size = 0;
  for (const g of groups) {
    current.push(g);
    size += g.length;
    if (size >= BATCH_SIZE) {
      batches.push(current);
      current = [];
      size = 0;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function retryByDocument(
  groups: Insertable[][],
  valuesOf: (items: Insertable[]) => Record<string, unknown>[],
  insertRows: (vals: Record<string, unknown>[]) => Promise<unknown[]>,
  orgId: string,
): Promise<{ created: number; skippedDup: number; refused: Insertable[][] }> {
  const out = { created: 0, skippedDup: 0, refused: [] as Insertable[][] };
  for (const group of groups) {
    const landed = await insertGroupOrNull(insertRows, valuesOf(group), orgId);
    if (landed === null) {
      out.refused.push(group);
    } else {
      out.created += landed;
      out.skippedDup += group.length - landed;
    }
  }
  return out;
}

// Rows skipped by the idempotency key or any unique rule are absent from the
// result; with numbering, numbers go only to landed rows, in row order.
function makeInserter(
  args: RunImportArgs<any>,
  db: DbInstance,
): (vals: Record<string, unknown>[]) => Promise<{ id: string }[]> {
  const { orgId, table, numbering, afterInsert } = args;
  const cols = getTableColumns(table) as Record<string, any>;
  const insertOn = async (
    exec: unknown,
    vals: Record<string, unknown>[],
  ): Promise<{ id: string }[]> => {
    const landed = (await (exec as any)
      .insert(table)
      .values(vals)
      .onConflictDoNothing()
      .returning({
        id: cols.id,
        ...(afterInsert ? { key: cols.importIdempotencyKey } : {}),
      })) as { id: string; key: string | null }[];
    if (afterInsert && landed.length > 0) {
      await afterInsert(exec as DbInstance, landed, vals);
    }
    return landed;
  };
  if (!numbering) {
    return afterInsert
      ? (vals) => db.transaction((tx) => insertOn(tx, vals))
      : (vals) => insertOn(db, vals);
  }
  return (vals) =>
    db.transaction(async (tx) => {
      const inserted = await insertOn(
        tx,
        vals.map((v) => ({
          ...v,
          [numbering.column]: pendingNumber(),
        })),
      );
      await numberLandedRows(tx, {
        table,
        column: numbering.column,
        orgId,
        ids: inserted.map((row) => row.id),
        next: (count) => numbering.next(tx, count),
      });
      return inserted;
    });
}

export async function runImport<T extends Record<string, unknown>>(
  args: RunImportArgs<T>,
): Promise<RunImportResult> {
  const { orgId, rows, skippedByUser, table, buildInsert } = args;
  const db = args.dbInstance ?? prodDb;
  const insertRows = makeInserter(args, db);

  let created = 0;
  let skippedDup = 0;
  let skippedByUserCount = 0;
  let failed = 0;
  const errors: {
    rowNumber: number;
    messages: string[];
    raw: Record<string, string>;
  }[] = [];

  // Partition: ok+warning go into the insert batch; blocked → error
  // CSV; skippedByUser is taken out of "ok" by row number.
  const insertable: Insertable[] = [];
  for (const r of rows) {
    if (r.kind === "blocked") {
      errors.push({
        rowNumber: r.rowNumber,
        messages: r.messages,
        raw: r.raw,
      });
      failed++;
      continue;
    }
    if (skippedByUser.has(r.rowNumber)) {
      skippedByUserCount++;
      continue;
    }
    insertable.push({
      row: r.data,
      idempotencyKey: r.idempotencyKey,
      rowNumber: r.rowNumber,
    });
  }

  const refusedKeys = new Set<string>();
  const refuse = (rowNumber: number) => {
    errors.push({
      rowNumber,
      messages: [args.rowRefusedMessage],
      raw: args.fileRows?.[rowNumber - 2] ?? {},
    });
    failed++;
  };
  for (const groups of toBatches(groupByKey(insertable))) {
    const batch = groups.flat();
    const valuesOf = (items: Insertable[]) =>
      items.map((b) => ({
        ...buildInsert(b.row as T),
        importIdempotencyKey: b.idempotencyKey,
      }));
    try {
      const values = valuesOf(batch);
      const inserted = await insertRows(values);
      created += inserted.length;
      skippedDup += values.length - inserted.length;
    } catch (err) {
      if (!isRowError(err)) throw err;
      // A failed statement saves nothing, so retry per document: a refused one
      // goes to the error CSV, the rest land. Reruns skip saved rows.
      log.warn("import batch refused, retrying by document", {
        orgId,
        rows: batch.length,
        ...describeDbError(err),
      });
      const retried = await retryByDocument(
        groups,
        valuesOf,
        insertRows,
        orgId,
      );
      created += retried.created;
      skippedDup += retried.skippedDup;
      for (const group of retried.refused) {
        refusedKeys.add(group[0].idempotencyKey);
        for (const g of group) refuse(g.rowNumber);
      }
    }
  }

  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  const errorCsv = errors.length > 0 ? buildErrorCsv(errors) : null;

  log.info("import run completed", {
    orgId,
    created,
    skippedDup,
    skippedByUser: skippedByUserCount,
    failed,
  });

  return {
    created,
    skippedDup,
    skippedByUser: skippedByUserCount,
    failed,
    errorCsv,
    refusedKeys: Array.from(refusedKeys),
  };
}

// Prefix fields starting with = + - @ tab CR with an apostrophe so spreadsheets
// do not run them as formulas; the parser consumes the apostrophe.
function csvEscape(s: string): string {
  let v = s;
  if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) {
    v = "'" + v;
  }
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export function buildErrorCsv(
  errors: {
    rowNumber: number;
    messages: string[];
    raw: Record<string, string>;
  }[],
): string {
  const allHeaders = new Set<string>();
  for (const e of errors) for (const k of Object.keys(e.raw)) allHeaders.add(k);
  const headers = ["row_number", "errors", ...Array.from(allHeaders)];
  const lines = [headers.join(",")];
  for (const e of errors) {
    const cells = [
      String(e.rowNumber),
      csvEscape(e.messages.join("; ")),
      ...Array.from(allHeaders).map((h) => csvEscape(e.raw[h] ?? "")),
    ];
    lines.push(cells.join(","));
  }
  return lines.join("\r\n");
}
