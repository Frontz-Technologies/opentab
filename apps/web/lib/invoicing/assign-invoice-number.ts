import { and, eq } from "drizzle-orm";
import { invoices } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import { assertNotExternal } from "./assert-not-external";
import { nextSequenceNumbers } from "@/lib/sequences";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Transaction;

// Idempotent invoice-number reservation. Called from publishInvoice
// / sendInvoice / createInvoice(publish=true). Drafts do not hold a
// number until they transition out of DRAFT.
//
// Race-safety:
//   - Same invoice, two concurrent publishes: the FOR UPDATE on the
//     invoice row blocks the second; when the second wakes, it
//     re-reads invoice_number, sees it's no longer null, and returns
//     the existing value without consuming a sequence slot.
//   - Different invoices, concurrent publishes: the FOR UPDATE on
//     the invoiceSequences row serialises them — each gets a
//     sequential number, no skips, no collisions.
//
// dbInstance is parameterised so unit tests can pass a PGlite db.
//
export async function assignInvoiceNumberIfMissing(
  invoiceId: string,
  orgId: string,
  dbInstance: DbOrTx = db,
): Promise<string> {
  return await dbInstance.transaction(async (tx) => {
    // Lock the invoice row first so two concurrent calls for the same
    // invoice serialise here — the second's re-read sees the number
    // is already assigned and short-circuits.
    const [invoiceRow] = await tx
      .select({
        invoiceNumber: invoices.invoiceNumber,
        origin: invoices.origin,
      })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)))
      .for("update");

    if (!invoiceRow) {
      throw new Error(
        `assignInvoiceNumberIfMissing: invoice ${invoiceId} not found in org ${orgId}`,
      );
    }
    // An external invoice keeps the number of the system that issued it,
    // even when that number is missing: it never takes one from here.
    assertNotExternal(invoiceRow);
    if (invoiceRow.invoiceNumber !== null) {
      return invoiceRow.invoiceNumber;
    }

    // The sequence row is locked after the invoice row, in that order.
    const [number] = await nextSequenceNumbers(tx, orgId, "invoice", 1);

    await tx
      .update(invoices)
      .set({ invoiceNumber: number, updatedAt: new Date() })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));

    return number;
  });
}
