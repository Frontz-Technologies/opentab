import { createLogger } from "@/lib/logging";
import { db as prodDb } from "@/lib/db";
import type { Db } from "@opentab/db";
import type { PgTable } from "drizzle-orm/pg-core";
import type { ImporterDescriptor, ImportRunResult, RowResult } from "./types";

const log = createLogger("import:runner");

const BATCH_SIZE = 100;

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
  dbInstance?: DbInstance;
}

export interface RunImportResult extends ImportRunResult {
  // Idempotency keys of rows the database refused. Rows of one document
  // share a key: the caller must not add line items for these.
  refusedKeys: string[];
}

// Logs only the pg error code, constraint and column: the message and
// `detail` hold row values. Drizzle can wrap the pg error in `cause`.
function describeDbError(err: unknown): {
  code?: string;
  constraint?: string;
  column?: string;
} {
  const e = err as { code?: string; constraint?: string; column?: string };
  const cause = (err as { cause?: typeof e } | null)?.cause;
  const src = e?.code !== undefined ? e : (cause ?? {});
  return { code: src.code, constraint: src.constraint, column: src.column };
}

// SQLSTATE class 22 (data exception) and 23 (constraint violation) mean
// the row is bad. Anything else (lost connection, timeout, no code) is
// not the row's fault: it must throw so the temp CSV stays for a retry.
function isRowError(err: unknown): boolean {
  const code = describeDbError(err).code;
  return typeof code === "string" && /^2[23]/.test(code);
}

// Inserts one row. Returns how many landed (0 = duplicate), or null when
// the database refused the row. Other errors throw.
async function insertRowOrNull(
  insertRows: (vals: Record<string, unknown>[]) => Promise<unknown[]>,
  value: Record<string, unknown>,
  orgId: string,
): Promise<number | null> {
  try {
    return (await insertRows([value])).length;
  } catch (err) {
    if (!isRowError(err)) throw err;
    log.warn("import row refused", { orgId, ...describeDbError(err) });
    return null;
  }
}

// Rows of one document share a key. If its first row is refused, the rest
// are refused too, so no line lands without its header.
async function retryRowByRow(
  batch: { idempotencyKey: string; rowNumber: number }[],
  values: Record<string, unknown>[],
  insertRows: (vals: Record<string, unknown>[]) => Promise<unknown[]>,
  refusedKeys: Set<string>,
  orgId: string,
): Promise<{ created: number; skippedDup: number; refused: number[] }> {
  const out = { created: 0, skippedDup: 0, refused: [] as number[] };
  for (let j = 0; j < batch.length; j++) {
    const key = batch[j].idempotencyKey;
    const landed = refusedKeys.has(key)
      ? null
      : await insertRowOrNull(insertRows, values[j], orgId);
    if (landed === null) {
      refusedKeys.add(key);
      out.refused.push(batch[j].rowNumber);
    } else {
      out.created += landed;
      out.skippedDup += 1 - landed;
    }
  }
  return out;
}

export async function runImport<T extends Record<string, unknown>>(
  args: RunImportArgs<T>,
): Promise<RunImportResult> {
  const { orgId, rows, skippedByUser, table, buildInsert } = args;
  const db = args.dbInstance ?? prodDb;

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
  const insertable: { row: T; idempotencyKey: string; rowNumber: number }[] =
    [];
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
  for (let i = 0; i < insertable.length; i += BATCH_SIZE) {
    const slice = insertable.slice(i, i + BATCH_SIZE);
    // A document with a refused row in an earlier batch is refused whole.
    const batch = slice.filter((b) => !refusedKeys.has(b.idempotencyKey));
    for (const b of slice) {
      if (refusedKeys.has(b.idempotencyKey)) refuse(b.rowNumber);
    }
    if (batch.length === 0) continue;
    const values = batch.map((b) => ({
      ...buildInsert(b.row),
      importIdempotencyKey: b.idempotencyKey,
    }));
    // Drizzle's onConflictDoNothing() with no target uses the
    // table's available unique constraints — the partial unique on
    // (orgId, importIdempotencyKey) catches duplicates from prior
    // runs. The `returning()` count tells us how many actually
    // landed; the difference is the dedup count.
    const insertRows = async (vals: Record<string, unknown>[]) =>
      (await (db as any)
        .insert(table)
        .values(vals)
        .onConflictDoNothing()
        .returning()) as unknown[];

    try {
      const inserted = await insertRows(values);
      created += inserted.length;
      skippedDup += values.length - inserted.length;
    } catch (err) {
      if (!isRowError(err)) throw err;
      // A failed statement saves nothing, so retry the batch one row at
      // a time: a refused row goes to the error CSV and the rest land.
      // Reruns are safe: the idempotency key skips saved rows.
      log.warn("import batch refused, retrying row by row", {
        orgId,
        rows: batch.length,
        ...describeDbError(err),
      });
      const retried = await retryRowByRow(
        batch,
        values,
        insertRows,
        refusedKeys,
        orgId,
      );
      created += retried.created;
      skippedDup += retried.skippedDup;
      for (const rowNumber of retried.refused) refuse(rowNumber);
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
