import { randomUUID } from "node:crypto";
import { getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

// Stands in for a row's number until the insert has shown which rows landed.
const PENDING_NUMBER = "pending-";

/** A unique stand-in number, for an insert that cannot know yet if its row lands. */
export function pendingNumber(): string {
  return `${PENDING_NUMBER}${randomUUID()}`;
}

/**
 * The second half of "insert first, number after": takes one number for each
 * row that landed and sets it, in row order, in one statement so the sequence
 * row stays locked only briefly. A row that did not land (it hit the
 * idempotency key) takes none. Call it on the transaction of the insert.
 * `next` takes `count` numbers, normally `nextSequenceNumbers`. Returns the
 * numbers set, in the order of `ids`.
 */
export async function numberLandedRows(
  tx: { execute: (query: ReturnType<typeof sql>) => unknown },
  args: {
    table: PgTable;
    column: string;
    orgId: string;
    ids: string[];
    next: (count: number) => Promise<string[]>;
  },
): Promise<string[]> {
  const { table, column, orgId, ids, next } = args;
  if (ids.length === 0) return [];
  const numbers = await next(ids.length);
  const cols = getTableColumns(table) as Record<string, { name: string }>;
  const pairs = sql.join(
    ids.map((id, i) => sql`(${id}::uuid, ${numbers[i]}::text)`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE ${table} AS t
    SET ${sql.identifier(cols[column].name)} = v.n
    FROM (VALUES ${pairs}) AS v(id, n)
    WHERE t.id = v.id AND t.org_id = ${orgId}
  `);
  return numbers;
}
