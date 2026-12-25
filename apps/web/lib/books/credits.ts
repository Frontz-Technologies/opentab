import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { documentLinks, documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { InvalidLinkError } from "./errors";
import { RECORD_STATUSES } from "./kinds";
import { Money } from "./money";

/** What a credit note issued elsewhere may exceed its caps by (rounding at the source). */
const EXTERNAL_TOLERANCE = "0.05";

/**
 * What issued (or booked) credits have credited on a document: the sum of their
 * link amounts. A link with no amount reduces nothing, and a draft or void
 * credit counts for nothing. `exceptCreditId` leaves one credit out.
 */
export async function creditedAmount(
  db: Db,
  orgId: string,
  documentId: string,
  exceptCreditId?: string,
): Promise<string> {
  const [row] = await db
    .select({ sum: sql<string>`coalesce(sum(${documentLinks.amount}), 0)` })
    .from(documentLinks)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, documentLinks.orgId),
        eq(documents.id, documentLinks.fromDocumentId),
      ),
    )
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.toDocumentId, documentId),
        inArray(documents.status, [...RECORD_STATUSES]),
        exceptCreditId
          ? ne(documentLinks.fromDocumentId, exceptCreditId)
          : undefined,
      ),
    );
  return new Money(row.sum).toFixed(2);
}

/** The sum of a credit note's link amounts, leaving one target out. */
export async function committedAmount(
  db: Db,
  orgId: string,
  creditId: string,
  exceptTargetId?: string,
): Promise<string> {
  const [row] = await db
    .select({ sum: sql<string>`coalesce(sum(${documentLinks.amount}), 0)` })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.fromDocumentId, creditId),
        isNotNull(documentLinks.amount),
        exceptTargetId
          ? ne(documentLinks.toDocumentId, exceptTargetId)
          : undefined,
      ),
    );
  return new Money(row.sum).toFixed(2);
}

/** A credit note OpenTab issues credits OpenTab's own invoice of the same client. */
export function assertOwnTarget(from: Document, to: Document): void {
  if (from.issuer !== "opentab") return;
  if (to.issuer !== "opentab") {
    throw new InvalidLinkError(
      "external_target",
      "A credit note takes only a document issued in OpenTab",
    );
  }
  if (to.contactId !== from.contactId) {
    throw new InvalidLinkError(
      "contact_mismatch",
      "A credit note and its invoice belong to one client",
    );
  }
}

type Amount = InstanceType<typeof Money>;

function tolerance(external: boolean): Amount {
  return new Money(external ? EXTERNAL_TOLERANCE : 0);
}

/** How much more the target can take from a credit (never below zero). */
export function room(limit: string, taken: string, external: boolean): Amount {
  return Money.max(new Money(limit).plus(tolerance(external)).minus(taken), 0);
}

/**
 * Checks every link of an issued-to-be credit note against its targets (the
 * caller has locked the credit and its targets): own invoice of the same client,
 * and the amounts. Used at issue and restore, as the links were only checked
 * against what was issued at link time.
 */
export async function assertCreditCaps(
  db: Db,
  orgId: string,
  credit: Document,
): Promise<void> {
  const external = credit.issuer === "external";
  const links = await db
    .select({
      toId: documentLinks.toDocumentId,
      amount: documentLinks.amount,
      target: documents,
    })
    .from(documentLinks)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, documentLinks.orgId),
        eq(documents.id, documentLinks.toDocumentId),
      ),
    )
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.fromDocumentId, credit.id),
        isNotNull(documentLinks.amount),
      ),
    );
  let total = new Money(0);
  for (const l of links) {
    // The links were checked when stored; the client may have changed since.
    assertOwnTarget(credit, l.target);
    if (l.target.status === "void" && !external) {
      throw new InvalidLinkError(
        "void_document",
        "A void document takes no credit",
      );
    }
    total = total.plus(l.amount!);
    const taken = await creditedAmount(db, orgId, l.toId, credit.id);
    const left = room(l.target.payableTotal, taken, external);
    if (new Money(l.amount!).gt(left)) {
      throw new InvalidLinkError(
        "over_credit",
        "The credits exceed the document's total",
        left.toFixed(2),
      );
    }
  }
  const left = room(credit.payableTotal, "0", external);
  if (total.gt(left)) {
    throw new InvalidLinkError(
      "over_credit",
      "The amounts exceed the credit note's total",
      left.toFixed(2),
    );
  }
}
