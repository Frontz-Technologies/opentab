import { and, eq } from "drizzle-orm";
import { creditNotes, invoiceSequences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import { formatInvoiceNumber } from "@/lib/invoicing/numbering";
import { assertCreditNoteNotExternal } from "@/lib/invoicing/assert-credit-note-not-external";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Transaction;

// Idempotent credit-note number reservation. Mirrors the invoice
// helper — same FOR UPDATE semantics, different table + sequence row
// keyed on type='credit_note'.
//
// Race-safety:
//   - Same credit note, two concurrent publishes: the FOR UPDATE on
//     the credit_note row blocks the second; when the second wakes,
//     it re-reads credit_note_number, sees it's no longer null, and
//     returns the existing value without consuming a sequence slot.
//   - Different credit notes, concurrent publishes: the FOR UPDATE
//     on the invoiceSequences row serialises them — each gets a
//     sequential number, no skips, no collisions.
//
// dbInstance is parameterised so unit tests can pass a PGlite db.
export async function assignCreditNoteNumberIfMissing(
  creditNoteId: string,
  orgId: string,
  dbInstance: DbOrTx = db,
): Promise<string> {
  // Ensure a sequence row exists. Single upsert against the unique
  // (orgId, type) index — a SELECT-then-INSERT pair would race when
  // two concurrent first-time publishes both took the INSERT branch.
  await dbInstance
    .insert(invoiceSequences)
    .values({ orgId, type: "credit_note", prefix: "CN-" })
    .onConflictDoNothing({
      target: [invoiceSequences.orgId, invoiceSequences.type],
    });

  return await dbInstance.transaction(async (tx) => {
    const [row] = await tx
      .select({
        creditNoteNumber: creditNotes.creditNoteNumber,
        origin: creditNotes.origin,
      })
      .from(creditNotes)
      .where(
        and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)),
      )
      .for("update");

    if (!row) {
      throw new Error(
        `assignCreditNoteNumberIfMissing: credit note ${creditNoteId} not found in org ${orgId}`,
      );
    }
    // A document issued elsewhere keeps the number it has, or none.
    assertCreditNoteNotExternal(row);
    if (row.creditNoteNumber !== null) {
      return row.creditNoteNumber;
    }

    const [seq] = await tx
      .select()
      .from(invoiceSequences)
      .where(
        and(
          eq(invoiceSequences.orgId, orgId),
          eq(invoiceSequences.type, "credit_note"),
        ),
      )
      .for("update");

    const number = formatInvoiceNumber({
      prefix: seq.prefix,
      nextNumber: seq.nextNumber,
      digitCount: seq.digitCount,
      includeYear: seq.includeYear,
    });

    await tx
      .update(invoiceSequences)
      .set({ nextNumber: seq.nextNumber + 1 })
      .where(
        and(eq(invoiceSequences.id, seq.id), eq(invoiceSequences.orgId, orgId)),
      );

    await tx
      .update(creditNotes)
      .set({ creditNoteNumber: number, updatedAt: new Date() })
      .where(
        and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)),
      );

    return number;
  });
}
