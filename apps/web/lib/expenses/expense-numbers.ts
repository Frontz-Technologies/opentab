import { and, eq, sql } from "drizzle-orm";
import { invoiceSequences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { formatInvoiceNumber } from "@/lib/invoicing/numbering";

import type { ExpenseTx } from "./lock-expense";

type Executor = Pick<typeof db, "insert" | "update"> | ExpenseTx;

/**
 * Takes the next `count` numbers of the organisation's expense sequence in one
 * statement, so two writers never get the same number. Pass the transaction
 * of the insert as `exec`: if the insert rolls back, the numbers are given
 * back with it.
 */
export async function nextExpenseNumbers(
  orgId: string,
  count: number,
  exec: Executor = db,
): Promise<string[]> {
  if (count < 1) return [];
  await exec
    .insert(invoiceSequences)
    .values({ orgId, type: "expense", prefix: "EXP-" })
    .onConflictDoNothing();

  const [seq] = await exec
    .update(invoiceSequences)
    .set({ nextNumber: sql`${invoiceSequences.nextNumber} + ${count}` })
    .where(
      and(
        eq(invoiceSequences.orgId, orgId),
        eq(invoiceSequences.type, "expense"),
      ),
    )
    .returning();

  const first = seq.nextNumber - count;
  return Array.from({ length: count }, (_, i) =>
    formatInvoiceNumber({
      prefix: seq.prefix,
      nextNumber: first + i,
      digitCount: seq.digitCount,
      includeYear: seq.includeYear,
    }),
  );
}
