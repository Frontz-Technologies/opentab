import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createDocumentOnceWith,
  createDocumentWith,
  type NewDocument,
} from "./create";
import { recordAutomaticPayment, type AutoProof } from "./automatic-payment";
import { assertFileFree, attachFile } from "./attachments";
import { InvalidContentError, ReplayedDocumentError } from "./errors";
import { hasSupplier } from "./input";
import { Money } from "./money";
import { assertPaidOn, payInFull } from "./paid-on";
import type { Totals } from "./totals";

/**
 * A repeat of a bill that was voided or deleted since is refused, not answered
 * with the row of the first. A repeat that asks for payment finds the bill paid, else
 * it is a conflict naming the bill and its state: never an answer that says ok.
 */
async function assertStillAsAsked(
  db: Db,
  orgId: string,
  id: string,
  paying: boolean,
) {
  const [row] = await db
    .select({
      status: documents.status,
      deletedAt: documents.deletedAt,
      paidTotal: documents.paidTotal,
    })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
  if (row?.status !== "booked" || row.deletedAt) {
    throw new InvalidContentError(
      "invalid_status",
      "The bill of this key is no longer booked",
    );
  }
  if (paying && !new Money(row.paidTotal).gt(0)) {
    throw new ReplayedDocumentError(id, "unpaid");
  }
}

/**
 * Books a supplier bill and, with `paidOn`, pays it in full that day: one
 * transaction, so a refused payment (closed period) leaves no bill. With `paid`
 * instead of a date, the proof pays it (`recordAutomaticPayment`). A supplier
 * (contact or name) is needed unless the bill is paid at once: somebody must be
 * owed. With an `importIdempotencyKey` a repeat gives the stored bill
 * (`created: false`) and records no second payment.
 */
export async function createBill(
  db: Db,
  input: {
    document: NewDocument;
    paidOn?: string;
    /** With the company's day: a bill dated after it is not paid. */
    paid?: (AutoProof & { today: string }) | null;
    /** A stored file of the organisation, attached as the bill is made. */
    fileId?: string;
    importIdempotencyKey?: string;
  },
): Promise<{
  id: string;
  number: string | null;
  totals: Totals;
  created: boolean;
}> {
  const { document, paidOn, paid, fileId, importIdempotencyKey: key } = input;
  if (document.kind !== "bill") {
    throw new InvalidContentError("invalid_status", "A bill has the kind bill");
  }
  const paying = paidOn !== undefined && paidOn !== null;
  if (paying) assertPaidOn(paidOn);
  if (paying && paid) {
    throw new InvalidContentError(
      "invalid_date",
      "A bill is paid on a date or by proof, not both",
    );
  }
  if (!paying && !paid && !hasSupplier(document)) {
    throw new InvalidContentError(
      "supplier_required",
      "An unpaid bill needs a supplier: a contact or a name",
    );
  }
  const opts = { supplierOptional: true };
  return db.transaction(async (tx) => {
    const made = key
      ? await createDocumentOnceWith(
          tx,
          { ...document, importIdempotencyKey: key },
          opts,
        )
      : {
          ...(await createDocumentWith(tx, document, opts)),
          created: true,
        };
    if (made.created && fileId) {
      await assertFileFree(tx, {
        orgId: document.orgId,
        documentId: made.id,
        fileId,
      });
      await attachFile(tx, {
        orgId: document.orgId,
        documentId: made.id,
        fileId,
        provenance: "manual",
      });
    }
    if (made.created && paying) {
      await payInFull(tx, {
        orgId: document.orgId,
        documentId: made.id,
        paidOn,
      });
    }
    // A repeat pays nothing again, and `paying` below is about `paidOn` only:
    // the same record answers with the bill also after its payment was undone.
    if (made.created && paid) {
      await recordAutomaticPayment(tx, {
        orgId: document.orgId,
        documentId: made.id,
        paid,
        today: paid.today,
      });
    }
    if (!made.created) {
      await assertStillAsAsked(tx, document.orgId, made.id, paying);
    }
    return made;
  });
}
