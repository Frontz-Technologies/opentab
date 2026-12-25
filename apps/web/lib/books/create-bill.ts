import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createDocument, createDocumentOnce, type NewDocument } from "./create";
import { InvalidContentError } from "./errors";
import { hasSupplier } from "./input";
import { assertPaidOn, payInFull } from "./paid-on";
import type { Totals } from "./totals";

/** A repeat of a bill that was voided or deleted since is refused, not answered with the old row. */
async function assertStillBooked(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select({ status: documents.status, deletedAt: documents.deletedAt })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
  if (row?.status !== "booked" || row.deletedAt) {
    throw new InvalidContentError(
      "invalid_status",
      "The bill of this key is no longer booked",
    );
  }
}

/**
 * Books a supplier bill and, with `paidOn`, pays it in full that day: one
 * transaction, so a refused payment (closed period) leaves no bill. A supplier
 * (contact or name) is needed unless the bill is paid at once: somebody must be
 * owed. With an `importIdempotencyKey` a repeat gives the stored bill
 * (`created: false`) and records no second payment.
 */
export async function createBill(
  db: Db,
  input: {
    document: NewDocument;
    paidOn?: string;
    importIdempotencyKey?: string;
  },
): Promise<{
  id: string;
  number: string | null;
  totals: Totals;
  created: boolean;
}> {
  const { document, paidOn, importIdempotencyKey: key } = input;
  if (document.kind !== "bill") {
    throw new InvalidContentError("invalid_status", "A bill has the kind bill");
  }
  const paying = paidOn !== undefined && paidOn !== null;
  if (paying) assertPaidOn(paidOn);
  if (!paying && !hasSupplier(document)) {
    throw new InvalidContentError(
      "supplier_required",
      "An unpaid bill needs a supplier: a contact or a name",
    );
  }
  const opts = { supplierOptional: true };
  return db.transaction(async (tx) => {
    const made = key
      ? await createDocumentOnce(
          tx,
          { ...document, importIdempotencyKey: key },
          opts,
        )
      : {
          ...(await createDocument(tx, document, opts)),
          created: true,
        };
    if (made.created && paying) {
      await payInFull(tx, {
        orgId: document.orgId,
        documentId: made.id,
        paidOn,
      });
    }
    if (!made.created) await assertStillBooked(tx, document.orgId, made.id);
    return made;
  });
}
