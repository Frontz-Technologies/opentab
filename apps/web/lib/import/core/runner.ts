import { randomUUID } from "node:crypto";
import { getTableColumns, sql } from "drizzle-orm";
import { createLogger } from "@/lib/logging";
import { db as prodDb } from "@/lib/db";
import type { Db } from "@opentab/db";
import type { PgTable } from "drizzle-orm/pg-core";
import type { ImporterDescriptor, ImportRunResult, RowResult } from "./types";

export { oversizedDocumentBlocker } from "./document-limits";

const log = createLogger("import:runner");

const BATCH_SIZE = 100;
// Stands in for a row's number until the insert has shown which rows landed.
const PENDING_NUMBER = "pending-";

export type DbInstance = Db;

export interface RunImportArgs<T extends Record<string, unknown>> {
  orgId: string;
  descriptor: ImporterDescriptor<T>;
  rows: RowResult<T>[];
  skippedByUser: Set<number>;
  // Drizzle table for the entity. Engine appends importIdempotencyKey
  // and applies ON CONFLICT DO NOTHING against the partial unique
  // (org_id, import_idempotency_key) WHERE import_idempotency_key IS NOT NULL.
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
  // Gives each row that lands its own number from a sequence, in row order.
  // Rows skipped as already imported take none. Runs in the same transaction
  // as the insert, so a refused batch gives its numbers back.
  numbering?: {
    column: string;
    next(
      exec: Parameters<Parameters<DbInstance["transaction"]>[0]>[0],
      count: number,
    ): Promise<string[]>;
  };
  dbInstance?: DbInstance;
}

export interface RunImportResult extends ImportRunResult {
  // Idempotency keys of rows the database refused. Rows of one document
  // share a key: the caller must not add line items for these.
  refusedKeys: string[];
}

// Logs only the pg error code, constraint and column: the message and
// `detail` hold row values. Drizzle can wrap the pg error in `cause`, and
// postgres-js names the fields `constraint_name` and `column_name`.
function describeDbError(err: unknown): {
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

// SQLSTATE class 22 (data exception) and 23 (constraint violation) mean
// the row is bad. Anything else (lost connection, timeout, no code) is
// not the row's fault: it must throw so the temp CSV stays for a retry.
export function isRowError(err: unknown): boolean {
  const code = describeDbError(err).code;
  return typeof code === "string" && /^2[23]/.test(code);
}

type Insertable = { row: unknown; idempotencyKey: string; rowNumber: number };

// Rows of one document share a key. They are saved in one statement, so a
// refused row means no header and no lines for the whole document. Returns
// how many rows the insert returned (a document's extra rows dedupe to 0),
// or null when the database refused it. Other errors throw.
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

// Returns the function that inserts one batch and gives back the rows that
// landed. A row that hits the idempotency key (or any unique rule) is skipped,
// so the returned rows tell the caller the dedup count. With `numbering`,
// numbers go only to rows that landed: the insert runs with a unique
// placeholder, then exactly as many numbers as rows came back are taken and
// set, in row order. A re-import or a repeated row takes none.
function makeInserter(
  args: RunImportArgs<any>,
  db: DbInstance,
): (vals: Record<string, unknown>[]) => Promise<{ id: string }[]> {
  const { orgId, table, numbering } = args;
  const cols = getTableColumns(table) as Record<string, any>;
  const insertOn = async (
    exec: unknown,
    vals: Record<string, unknown>[],
  ): Promise<{ id: string }[]> =>
    (await (exec as any)
      .insert(table)
      .values(vals)
      .onConflictDoNothing()
      .returning({ id: cols.id })) as { id: string }[];
  if (!numbering) return (vals) => insertOn(db, vals);
  return (vals) =>
    db.transaction(async (tx) => {
      const inserted = await insertOn(
        tx,
        vals.map((v) => ({
          ...v,
          [numbering.column]: `${PENDING_NUMBER}${randomUUID()}`,
        })),
      );
      const numbers = await numbering.next(tx, inserted.length);
      if (inserted.length > 0) {
        // One statement, so the sequence row stays locked only briefly.
        const pairs = sql.join(
          inserted.map((row, i) => sql`(${row.id}::uuid, ${numbers[i]}::text)`),
          sql`, `,
        );
        await (tx as any).execute(sql`
          UPDATE ${table} AS t
          SET ${sql.identifier(cols[numbering.column].name)} = v.n
          FROM (VALUES ${pairs}) AS v(id, n)
          WHERE t.id = v.id AND t.org_id = ${orgId}
        `);
      }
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
      // A failed statement saves nothing, so retry the batch one document
      // at a time: a refused document goes to the error CSV, the rest land.
      // Reruns are safe: the idempotency key skips saved rows.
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

// CSV-injection guard (OWASP) — same shape as lib/activities/csv.ts.
// Excel / Numbers / Sheets interpret a field whose first character is
// one of `= + - @ \t \r` as a formula on import (e.g.
// `=cmd|/c calc!A0`). Error CSV cells echo the user's own input
// straight back, so a hostile or accidentally-malformed value would
// otherwise execute on open. Prefix such fields with a single
// apostrophe — the apostrophe is consumed by the spreadsheet parser
// as a string-literal marker and doesn't appear in the rendered cell.
function csvEscape(s: string): string {
  let v = s;
  if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) {
    v = "'" + v;
  }
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

function buildErrorCsv(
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
