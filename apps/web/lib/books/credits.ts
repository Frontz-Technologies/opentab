import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { documentLinks, documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { frozenCounterparty } from "./counterparty";
import { InvalidLinkError } from "./errors";
import { RECORD_STATUSES } from "./kinds";
import { Money, ROUNDING_TOLERANCE } from "./money";

/**
 * A link with no amount reduces nothing, and a draft or void credit counts for
 * nothing.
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

/**
 * A credit read from a source is taken as it stands and may exceed its caps by
 * the tolerance; one typed here is held to them.
 */
export const isFromSource = (credit: Document): boolean =>
  credit.issuer === "external" &&
  !(credit.kind === "supplier_credit" && credit.origin === "manual");

/**
 * Contact, else tax ID, else name. A side that states none of what the other
 * states cannot be told apart from it.
 */
async function isSameSupplier(
  db: Db,
  credit: Document,
  bill: Document,
): Promise<boolean> {
  const a = {
    ...credit,
    ...(await frozenCounterparty(db, credit.orgId, credit)),
  };
  const b = { ...bill, ...(await frozenCounterparty(db, bill.orgId, bill)) };
  if (a.contactId && b.contactId) return a.contactId === b.contactId;
  if (a.counterpartyTaxId && b.counterpartyTaxId) {
    return a.counterpartyTaxId === b.counterpartyTaxId;
  }
  const name = (d: typeof a) => d.counterpartyName?.trim().toLowerCase();
  return !name(a) || !name(b) || name(a) === name(b);
}

/**
 * A credit note OpenTab issues credits OpenTab's own invoice of the same
 * client; a supplier credit a person entered, a bill of the same supplier.
 */
export async function assertOwnTarget(
  db: Db,
  from: Document,
  to: Document,
): Promise<void> {
  if (from.kind === "supplier_credit") {
    if (!isFromSource(from) && !(await isSameSupplier(db, from, to))) {
      throw new InvalidLinkError(
        "contact_mismatch",
        "A supplier credit and its bill belong to one supplier",
      );
    }
    return;
  }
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
  return new Money(external ? ROUNDING_TOLERANCE : 0);
}

/** A fee or tax withheld that the credit does not cover stays open. */
export function linkAmount(
  creditPayable: string,
  targetPayable: string,
  alreadyCredited: string,
): string | null {
  const amount = Money.min(
    creditPayable,
    new Money(targetPayable).minus(alreadyCredited),
  );
  return amount.lte(0) ? null : amount.toFixed(2);
}

/** How much more the target can take from a credit (never below zero). */
export function room(limit: string, taken: string, external: boolean): Amount {
  return Money.max(new Money(limit).plus(tolerance(external)).minus(taken), 0);
}

/**
 * Used at issue and restore: at link time the caps saw only what was issued.
 * The caller has locked the credit and its targets.
 */
export async function assertCreditCaps(
  db: Db,
  orgId: string,
  credit: Document,
): Promise<void> {
  const external = isFromSource(credit);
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
    await assertOwnTarget(db, credit, l.target);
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
