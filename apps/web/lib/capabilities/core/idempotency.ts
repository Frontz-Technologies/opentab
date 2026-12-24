import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { idempotencyKeys } from "@opentab/db/schema";
import {
  CapabilityError,
  type CapabilityErrorDto,
  type CapabilityResult,
} from "./errors";

const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,255}$/;

/** An idempotency key: 1 to 255 characters of letters, digits and . _ : - */
export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/** One keyed call: the row it claims, and what a retry must match. */
export type KeyId = {
  orgId: string;
  userId: string;
  key: string;
  capability: string;
  inputHash: string;
};

/** What a key stores: the data, or the failure a hook ended the call with. */
export type StoredAnswer =
  { ok: true; data: unknown } | { ok: false; error: CapabilityErrorDto };

const rowOf = (id: KeyId) =>
  and(
    eq(idempotencyKeys.orgId, id.orgId),
    eq(idempotencyKeys.userId, id.userId),
    eq(idempotencyKeys.key, id.key),
  );

const read = async (db: Db, id: KeyId) =>
  (await db.select().from(idempotencyKeys).where(rowOf(id)).limit(1))[0];

const unfinished = () =>
  new CapabilityError(
    "conflict",
    "The first call with this key was saved, but its follow-up work has not finished. Try again in a moment. If this stays, check the record and use a new key.",
  );

/** A stored answer, or why this call may not have it. */
function answerFor(
  row: NonNullable<Awaited<ReturnType<typeof read>>>,
  id: KeyId,
): StoredAnswer {
  if (row.capability !== id.capability || row.inputHash !== id.inputHash) {
    throw new CapabilityError(
      "idempotency_mismatch",
      "This key was already used for another call. Use a new key.",
    );
  }
  if (!row.completedAt) throw unfinished();
  return row.response as StoredAnswer;
}

/** The stored answer for a key, or null when nothing was claimed yet. */
export async function lookup(db: Db, id: KeyId): Promise<StoredAnswer | null> {
  const row = await read(db, id);
  return row ? answerFor(row, id) : null;
}

/**
 * The first statement of a command's transaction. Null: the key is ours. A
 * second call with one key waits here for the first transaction to end, then
 * gets its answer; if the first rolled back, the claim succeeds.
 */
export async function claim(db: Db, id: KeyId): Promise<StoredAnswer | null> {
  const [won] = await db
    .insert(idempotencyKeys)
    .values(id)
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (won) return null;
  const row = await read(db, id);
  // The purge removed it between our insert and this read.
  if (!row) throw unfinished();
  return answerFor(row, id);
}

/** In the command's transaction. Not done while after-commit hooks are still to run. */
export async function storeAnswer(
  db: Db,
  id: KeyId,
  data: unknown,
  done: boolean,
) {
  const answer: StoredAnswer = { ok: true, data };
  await db
    .update(idempotencyKeys)
    .set({ response: answer, completedAt: done ? sql`now()` : null })
    .where(rowOf(id));
}

/** After the hooks, in a scope of its own: complete the key, with a hook's failure if any. */
export async function finish(db: Db, id: KeyId, failure?: CapabilityErrorDto) {
  await db
    .update(idempotencyKeys)
    .set({
      ...(failure && {
        response: { ok: false, error: failure } satisfies StoredAnswer,
      }),
      completedAt: sql`now()`,
    })
    .where(rowOf(id));
}

/** A stored answer as the caller of a retry sees it. */
export function replayOf(answer: StoredAnswer): CapabilityResult<unknown> {
  return { ...answer, replayed: true };
}
