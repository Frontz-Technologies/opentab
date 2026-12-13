import { and, eq } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { creditNotes, invoices } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { nextSequenceNumbers } from "@/lib/sequences";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Transaction;

type Config =
  | {
      table: typeof invoices;
      numberKey: "invoiceNumber";
      type: "invoice";
      label: string;
      refuseExternal: (row: { origin: string }) => void;
    }
  | {
      table: typeof creditNotes;
      numberKey: "creditNoteNumber";
      type: "credit_note";
      label: string;
      refuseExternal: (row: { origin: string }) => void;
    };

/**
 * Gives a document its number at first issue, once. The document row is
 * locked first and the sequence row after it, so two calls for the same
 * document end with one number and no slot is used twice. A document issued
 * elsewhere keeps the number it has, or none: `refuseExternal` throws for it.
 * Pass a transaction or a database as `dbInstance`; a database opens its own
 * transaction.
 */
export async function assignNumberIfMissing(
  config: Config,
  id: string,
  orgId: string,
  dbInstance: DbOrTx,
): Promise<string> {
  const { table, numberKey, type, label, refuseExternal } = config;
  const numberColumn = table[numberKey as keyof typeof table] as PgColumn;
  const idColumn = table.id as PgColumn;
  const orgColumn = table.orgId as PgColumn;

  return await dbInstance.transaction(async (tx) => {
    const [row] = await tx
      .select({ number: numberColumn, origin: table.origin })
      .from(table)
      .where(and(eq(idColumn, id), eq(orgColumn, orgId)))
      .for("update");

    if (!row) {
      throw new Error(`${label} ${id} not found in org ${orgId}`);
    }
    refuseExternal(row);
    if (row.number !== null) return row.number as string;

    const [number] = await nextSequenceNumbers(tx, orgId, type, 1);

    await tx
      .update(table)
      .set({ [numberKey]: number, updatedAt: new Date() })
      .where(and(eq(idColumn, id), eq(orgColumn, orgId)));

    return number;
  });
}
