import { and, eq } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { creditNotes, invoices } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { nextSequenceNumbers } from "@/lib/sequences";
import { assertNotExternal } from "./assert-not-external";
import { assertCreditNoteNotExternal } from "./assert-credit-note-not-external";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

const DOCUMENTS = {
  invoice: {
    table: invoices,
    numberKey: "invoiceNumber",
    refuseExternal: assertNotExternal,
  },
  credit_note: {
    table: creditNotes,
    numberKey: "creditNoteNumber",
    refuseExternal: assertCreditNoteNotExternal,
  },
} as const;

export type NumberedDocumentType = keyof typeof DOCUMENTS;

/**
 * Gives an invoice or credit note its number at first issue, once. Drafts hold
 * no number. The document row is locked first and the sequence row after it,
 * so two calls for the same document end with one number and no slot is used
 * twice. A document issued elsewhere keeps the number it has, or none:
 * `refuseExternal` throws for it. Runs in `exec`, a transaction (or a
 * database, which opens one).
 */
export async function assignDocumentNumber(
  type: NumberedDocumentType,
  id: string,
  orgId: string,
  exec: Db | Transaction,
): Promise<string> {
  const { table, numberKey, refuseExternal } = DOCUMENTS[type];
  const numberColumn = table[numberKey as keyof typeof table] as PgColumn;
  const idColumn = table.id as PgColumn;
  const orgColumn = table.orgId as PgColumn;

  return await exec.transaction(async (tx) => {
    const [row] = await tx
      .select({ number: numberColumn, origin: table.origin })
      .from(table)
      .where(and(eq(idColumn, id), eq(orgColumn, orgId)))
      .for("update");

    if (!row) {
      throw new Error(`${type} ${id} not found in org ${orgId}`);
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
