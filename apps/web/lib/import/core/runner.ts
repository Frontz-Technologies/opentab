import { getTableColumns } from "drizzle-orm";
import { createLogger } from "@/lib/logging";
import type { Db } from "@opentab/db";
import type { PgTable } from "drizzle-orm/pg-core";
import type {
  ImporterDescriptor,
  RefusedRow,
  RowResult,
  RunCounts,
  SkippedRow,
} from "./types";
import { skippedRow } from "./types";

const log = createLogger("import:runner");

const BATCH_SIZE = 100;

export interface RunImportArgs<T extends Record<string, unknown>> {
  orgId: string;
  descriptor: ImporterDescriptor<T>;
  rows: RowResult<T>[];
  // Engine appends importIdempotencyKey and applies ON CONFLICT DO NOTHING to
  // partial unique (org_id, import_idempotency_key) WHERE it IS NOT NULL
  table: PgTable;
  // Builds the column-shape insert payload for one row. Engine adds
  // importIdempotencyKey on top automatically.
  buildInsert(row: T): Record<string, unknown>;
  // The parsed CSV rows (row n is at index n - 2), so a refused row keeps
  // its values in the error CSV and the user can fix it and re-upload.
  fileRows?: Record<string, string>[];
  // In the insert's transaction, for rows of other tables that belong to the
  // landed rows.
  afterInsert?(
    exec: Db,
    landed: Landed[],
    values: Record<string, unknown>[],
  ): Promise<void>;
  // A transaction: each insert takes a savepoint of its own on it.
  db: Db;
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

type Landed = { id: string; key: string | null };
type InsertRows = (vals: Record<string, unknown>[]) => Promise<Landed[]>;

type Insertable = { row: unknown; idempotencyKey: string; rowNumber: number };

// Per key the first row landed; every other row of the call was skipped.
function skippedOf(items: Insertable[], landed: Landed[]): SkippedRow[] {
  const left = new Set(landed.map((l) => l.key));
  return items
    .filter((i) => !left.delete(i.idempotencyKey))
    .map((i) => skippedRow(i.rowNumber));
}

// Rows of one document insert in one statement. Null when the database refused
// them.
async function insertGroupOrNull(
  insertRows: InsertRows,
  values: Record<string, unknown>[],
  orgId: string,
): Promise<Landed[] | null> {
  try {
    return await insertRows(values);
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
  insertRows: InsertRows,
  orgId: string,
) {
  const out = {
    created: 0,
    skipped: [] as SkippedRow[],
    refused: [] as Insertable[][],
  };
  for (const group of groups) {
    const landed = await insertGroupOrNull(insertRows, valuesOf(group), orgId);
    if (landed === null) {
      out.refused.push(group);
    } else {
      out.created += landed.length;
      out.skipped.push(...skippedOf(group, landed));
    }
  }
  return out;
}

// Rows skipped by the idempotency key or any unique rule are absent from the
// result.
function makeInserter(args: RunImportArgs<any>): InsertRows {
  const { table, afterInsert, db } = args;
  const cols = getTableColumns(table) as Record<string, any>;
  const insertOn = async (
    exec: Db,
    vals: Record<string, unknown>[],
  ): Promise<Landed[]> => {
    const landed = (await exec
      .insert(table)
      .values(vals)
      .onConflictDoNothing()
      .returning({
        id: cols.id,
        key: cols.importIdempotencyKey,
      })) as Landed[];
    if (afterInsert && landed.length > 0) {
      await afterInsert(exec, landed, vals);
    }
    return landed;
  };
  // Always nested: a refused statement must not abort the caller's transaction.
  return (vals) => db.transaction((tx) => insertOn(tx, vals));
}

export async function runImport<T extends Record<string, unknown>>(
  args: RunImportArgs<T>,
): Promise<RunCounts> {
  const { orgId, rows, buildInsert } = args;
  const insertRows = makeInserter(args);

  let created = 0;
  const skipped: SkippedRow[] = [];
  const refused: RefusedRow[] = [];

  // ok and warning rows go into the insert batch, blocked rows are refused.
  const insertable: Insertable[] = [];
  for (const r of rows) {
    if (r.kind === "blocked") {
      refused.push({ row: r.rowNumber, cells: r.raw, messages: r.messages });
      continue;
    }
    insertable.push({
      row: r.data,
      idempotencyKey: r.idempotencyKey,
      rowNumber: r.rowNumber,
    });
  }

  // Never built from the database error: that can carry other rows' values.
  const refuse = (rowNumber: number) =>
    refused.push({
      row: rowNumber,
      cells: args.fileRows?.[rowNumber - 2] ?? {},
      messages: [{ key: "errorRowRefused" }],
    });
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
      skipped.push(...skippedOf(batch, inserted));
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
      skipped.push(...retried.skipped);
      for (const group of retried.refused) {
        for (const g of group) refuse(g.rowNumber);
      }
    }
  }

  refused.sort((a, b) => a.row - b.row);
  skipped.sort((a, b) => a.row - b.row);
  return { created, skipped, refused };
}
