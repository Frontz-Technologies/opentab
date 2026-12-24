import { getTableColumns, getTableName } from "drizzle-orm";
import { createLogger } from "@/lib/logging";
import { inOrg, lockOrgWork } from "@/lib/tenancy";
import { numberLandedRows, pendingNumber } from "@/lib/sequences";
import type { Db } from "@opentab/db";
import type { PgTable } from "drizzle-orm/pg-core";
import type { ImporterDescriptor, ImportRunResult, RowResult } from "./types";

export { oversizedDocumentBlocker } from "./document-limits";

const log = createLogger("import:runner");

const BATCH_SIZE = 100;
type DbInstance = Db;

export type FinalCounts = Omit<ImportRunResult, "errorCsv"> & {
  interrupted?: boolean;
};

// A batch failed after earlier batches were saved: `saved` records are in.
export class ImportInterruptedError extends Error {
  constructor(
    readonly saved: number,
    options: { cause: unknown },
  ) {
    super("import interrupted", options);
  }
}

// The rows of one document (rows sharing an idempotency key), whether its
// header landed now, was there already, or is a duplicate.
export interface ImportedDocument<T> {
  idempotencyKey: string;
  rows: T[];
}

export interface RunImportArgs<T extends Record<string, unknown>> {
  orgId: string;
  userId?: string | null;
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
    next(exec: DbInstance, count: number): Promise<string[]>;
  };
  // Text for an existing document that is cancelled, external, reported to a
  // tax authority, or differs from the file in contact, issue date, currency
  // or total (see addChildren); defaults to rowRefusedMessage.
  rowDiffersMessage?: string;
  // Runs on the batch's transaction right after its headers, for the
  // documents of the batch: lines and totals. A refused row there refuses the
  // document, so a document is saved whole or not at all. It returns how many
  // existing documents it completed and the keys of those it left unchanged
  // because they differ from the file; those rows go to the error file.
  addChildren?(
    db: DbInstance,
    docs: ImportedDocument<T>[],
    landedIds: string[],
  ): Promise<{ completed: number; differing: string[] } | void>;
  // Runs once on the transaction of the last batch (or alone when nothing was
  // saved), with the counts so far: the activity entry. If it fails, that
  // batch is not saved. After a crash in a later batch it runs once more, on
  // its own transaction, for the batches already saved (`interrupted`), and
  // only as far as the database still answers.
  finalize?(db: DbInstance, counts: FinalCounts): Promise<void>;
  // The pool the batches open their transactions on; defaults to the app pool.
  dbInstance?: DbInstance;
}

// Logs only code, constraint and column: message and detail hold row values.
// Drizzle can wrap the pg error in cause; postgres-js names *_name fields.
function describeDbError(err: unknown): {
  errorName: string;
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
    errorName: err instanceof Error ? err.name : "Unknown",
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

// Rows skipped by the idempotency key or any unique rule are absent from the
// result; with numbering, numbers go only to landed rows, in row order.
async function insertHeaders(
  args: RunImportArgs<any>,
  db: DbInstance,
  vals: Record<string, unknown>[],
): Promise<{ id: string }[]> {
  const { orgId, table, numbering } = args;
  const cols = getTableColumns(table) as Record<string, any>;
  const inserted = (await (db as any)
    .insert(table)
    .values(
      numbering
        ? vals.map((v) => ({ ...v, [numbering.column]: pendingNumber() }))
        : vals,
    )
    .onConflictDoNothing()
    .returning({ id: cols.id })) as { id: string }[];
  if (numbering) {
    await numberLandedRows(db, {
      table,
      column: numbering.column,
      orgId,
      ids: inserted.map((row) => row.id),
      next: (count) => numbering.next(db, count),
    });
  }
  return inserted;
}

type BatchOutcome = {
  created: number;
  skippedDup: number;
  completed: number;
  refused: Insertable[][];
  differing: Insertable[][];
};

type RowError = {
  rowNumber: number;
  messages: string[];
  raw: Record<string, string>;
};

// ok+warning rows go into the insert batches; blocked rows go to the error
// CSV; skippedByUser is taken out of "ok" by row number.
function partitionRows<T>(rows: RowResult<T>[], skippedByUser: Set<number>) {
  const insertable: Insertable[] = [];
  const errors: RowError[] = [];
  let skippedByUserCount = 0;
  for (const r of rows) {
    if (r.kind === "blocked") {
      errors.push({
        rowNumber: r.rowNumber,
        messages: r.messages,
        raw: r.raw,
      });
    } else if (skippedByUser.has(r.rowNumber)) {
      skippedByUserCount++;
    } else {
      insertable.push({
        row: r.data,
        idempotencyKey: r.idempotencyKey,
        rowNumber: r.rowNumber,
      });
    }
  }
  return { insertable, errors, skippedByUserCount };
}

const valuesOf = (args: RunImportArgs<any>, items: Insertable[]) =>
  items.map((b) => ({
    ...args.buildInsert(b.row),
    importIdempotencyKey: b.idempotencyKey,
  }));

// Headers and the children of the given documents on one savepoint: a
// refused row anywhere in them undoes all of them.
const saveDocuments = (
  args: RunImportArgs<any>,
  db: DbInstance,
  groups: Insertable[][],
) =>
  db.transaction(async (tx) => {
    const landed = await insertHeaders(args, tx, valuesOf(args, groups.flat()));
    const children = await args.addChildren?.(
      tx,
      groups.map((g) => ({
        idempotencyKey: g[0].idempotencyKey,
        rows: g.map((i) => i.row),
      })),
      landed.map((row) => row.id),
    );
    const differing = new Set(children?.differing);
    return {
      landed: landed.length,
      completed: children?.completed ?? 0,
      differing: groups.filter((g) => differing.has(g[0].idempotencyKey)),
    };
  });

// One batch on one tenant transaction. A refused batch is retried by
// document: a refused one goes to the error CSV, the rest land.
const saveBatch = async (
  args: RunImportArgs<any>,
  db: DbInstance,
  groups: Insertable[][],
): Promise<BatchOutcome> => {
  const size = groups.flat().length;
  // Batches of one table in one organisation take turns: files that share
  // documents in opposite order would wait on each other's headers, and the
  // database would end one of them with a deadlock.
  await lockOrgWork(db, `import:${getTableName(args.table)}`, args.orgId);
  try {
    const saved = await saveDocuments(args, db, groups);
    return {
      created: saved.landed,
      skippedDup: size - saved.landed - saved.differing.flat().length,
      completed: saved.completed,
      refused: [],
      differing: saved.differing,
    };
  } catch (err) {
    if (!isRowError(err)) throw err;
    log.warn("import batch refused, retrying by document", {
      orgId: args.orgId,
      rows: size,
      ...describeDbError(err),
    });
  }
  const out: BatchOutcome = {
    created: 0,
    skippedDup: 0,
    completed: 0,
    refused: [],
    differing: [],
  };
  for (const group of groups) {
    try {
      const saved = await saveDocuments(args, db, [group]);
      out.created += saved.landed;
      out.completed += saved.completed;
      out.differing.push(...saved.differing);
      out.skippedDup +=
        group.length - saved.landed - saved.differing.flat().length;
    } catch (err) {
      if (!isRowError(err)) throw err;
      log.warn("import document refused", {
        orgId: args.orgId,
        ...describeDbError(err),
      });
      out.refused.push(group);
    }
  }
  return out;
};

export async function runImport<T extends Record<string, unknown>>(
  args: RunImportArgs<T>,
): Promise<ImportRunResult> {
  const { orgId, rows, skippedByUser } = args;
  const inScope = <R>(fn: (db: DbInstance) => Promise<R>) =>
    inOrg({ orgId, userId: args.userId }, fn, { base: args.dbInstance });

  let created = 0;
  let skippedDup = 0;
  let failed = 0;
  let completed = 0;
  const { insertable, errors, skippedByUserCount } = partitionRows(
    rows,
    skippedByUser,
  );
  failed += errors.length;

  const counts = () => ({
    created,
    skippedDup,
    skippedByUser: skippedByUserCount,
    failed,
    completed,
  });
  // The counts and error rows of a batch are taken over only once its
  // transaction has committed, so they never describe rows that were rolled back.
  const take = (out: BatchOutcome) => {
    created += out.created;
    skippedDup += out.skippedDup;
    completed += out.completed;
    const bad = [
      ...out.refused.map((group) => ({ group, text: args.rowRefusedMessage })),
      ...out.differing.map((group) => ({
        group,
        text: args.rowDiffersMessage ?? args.rowRefusedMessage,
      })),
    ];
    for (const { group, text } of bad) {
      for (const g of group) {
        errors.push({
          rowNumber: g.rowNumber,
          messages: [text],
          raw: args.fileRows?.[g.rowNumber - 2] ?? {},
        });
        failed++;
      }
    }
  };
  // After a crash the run entry covers the batches already saved.
  const recordInterrupted = async () => {
    if (!args.finalize) return;
    try {
      await inScope((db) =>
        args.finalize!(db, { ...counts(), interrupted: true }),
      );
    } catch (err) {
      log.error("import run entry not written", {
        orgId,
        ...describeDbError(err),
      });
    }
  };
  const batches = toBatches(groupByKey(insertable));
  for (const [i, groups] of batches.entries()) {
    const isLast = i === batches.length - 1;
    let out: BatchOutcome;
    try {
      out = await inScope(async (db) => {
        const outcome = await saveBatch(args, db, groups);
        if (isLast && args.finalize) {
          await args.finalize(db, {
            created: created + outcome.created,
            skippedDup: skippedDup + outcome.skippedDup,
            skippedByUser: skippedByUserCount,
            failed:
              failed + [...outcome.refused, ...outcome.differing].flat().length,
            completed: completed + outcome.completed,
          });
        }
        return outcome;
      });
    } catch (err) {
      if (created + completed === 0) throw err;
      log.error("import stopped after saving earlier batches", {
        orgId,
        ...counts(),
        ...describeDbError(err),
      });
      await recordInterrupted();
      throw new ImportInterruptedError(created + completed, { cause: err });
    }
    take(out);
  }
  if (batches.length === 0 && args.finalize) {
    await inScope((db) => args.finalize!(db, counts()));
  }

  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  const errorCsv = errors.length > 0 ? buildErrorCsv(errors) : null;

  log.info("import run completed", { orgId, ...counts() });

  return { ...counts(), errorCsv };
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
