import { and, eq, sql } from "drizzle-orm";
import { invoiceSequences } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { formatInvoiceNumber } from "./number-format";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type SequenceType = "invoice" | "credit_note" | "quote" | "expense";

const DEFAULT_PREFIX: Record<SequenceType, string> = {
  invoice: "INV-",
  credit_note: "CN-",
  quote: "QTE-",
  expense: "EXP-",
};

/**
 * Takes the next `count` numbers of an organisation's sequence in one
 * statement, so two writers never get the same number. The sequence row is
 * created with the type's default prefix when missing, and the org's own
 * pattern or prefix is honoured. Pass the transaction of the write that
 * uses the numbers as `exec`: if it rolls back, the numbers are given back
 * with it.
 */
export async function nextSequenceNumbers(
  exec: Db | Transaction,
  orgId: string,
  type: SequenceType,
  count: number,
): Promise<string[]> {
  if (count < 1) return [];
  await exec
    .insert(invoiceSequences)
    .values({ orgId, type, prefix: DEFAULT_PREFIX[type] })
    .onConflictDoNothing({
      target: [invoiceSequences.orgId, invoiceSequences.type],
    });

  const [seq] = await exec
    .update(invoiceSequences)
    .set({ nextNumber: sql`${invoiceSequences.nextNumber} + ${count}` })
    .where(
      and(eq(invoiceSequences.orgId, orgId), eq(invoiceSequences.type, type)),
    )
    .returning();

  const first = seq.nextNumber - count;
  return Array.from({ length: count }, (_, i) =>
    formatInvoiceNumber({
      prefix: seq.prefix,
      nextNumber: first + i,
      digitCount: seq.digitCount,
      includeYear: seq.includeYear,
      pattern: seq.pattern,
    }),
  );
}
