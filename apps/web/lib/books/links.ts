import { and, eq } from "drizzle-orm";
import { documentLinks } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { committedAmount, creditedAmount, room } from "./credits";
import { InvalidLinkError, translateDbError } from "./errors";
import { canLink, type Kind, type LinkType } from "./kinds";
import { Money, minorUnits } from "./money";
import { assertPeriodOpen } from "./period";
import { lockDocument, lockDocuments } from "./state";

/** Locks the documents a credit note is linked to, in one statement (the credit is locked already). */
export async function lockLinkedTargets(
  db: Db,
  orgId: string,
  creditId: string,
  more: string[] = [],
): Promise<void> {
  const links = await db
    .select({ to: documentLinks.toDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, creditId),
      ),
    );
  await lockDocuments(db, orgId, [...links.map((l) => l.to), ...more]);
}

/**
 * Links two documents. `amount` (credits only) is the part of the credit note
 * that belongs to the target; null names no split and reduces no balance.
 * Locks the credit first, then everything it is linked to in one statement, so
 * two credit notes over the same invoices take turns. Only the date of the
 * linking document is checked against closed periods. Linking the same pair
 * again replaces the amount, or keeps it when no amount is given. A credit note
 * issued elsewhere that goes over a cap is stored with no amount (beyond a
 * 0.05 tolerance).
 */
export async function createDocumentLink(
  db: Db,
  input: {
    orgId: string;
    fromDocumentId: string;
    toDocumentId: string;
    type: LinkType;
    amount?: string | null;
  },
): Promise<void> {
  const { orgId, fromDocumentId, toDocumentId, type } = input;
  const keepSplit = input.amount == null;
  let amount = input.amount ?? null;
  const from = await lockDocument(db, orgId, fromDocumentId);
  await lockLinkedTargets(db, orgId, fromDocumentId, [toDocumentId]);
  const [to] = await lockDocuments(db, orgId, [toDocumentId]);
  if (!canLink(type, from.kind as Kind, to.kind as Kind)) {
    throw new InvalidLinkError(
      "pair",
      `A ${from.kind} cannot ${type} a ${to.kind}`,
    );
  }
  await assertPeriodOpen(db, orgId, [from.issueDate]);

  if (amount !== null) {
    if (type !== "credits" || !new Money(amount).gt(0)) {
      throw new InvalidLinkError(
        "amount",
        "Only a credit link has a positive amount",
      );
    }
    if (new Money(amount).decimalPlaces() > minorUnits(from.currencyCode)) {
      throw new InvalidLinkError("amount", "Too many decimals in the amount");
    }
    if (from.currencyCode !== to.currencyCode) {
      throw new InvalidLinkError(
        "currency",
        "A credit link needs one currency",
      );
    }
    if (from.status === "void" || to.status === "void") {
      throw new InvalidLinkError(
        "void_document",
        "A void document takes no credit",
      );
    }
    const external = from.issuer === "external";
    // The same pair is replaced, so it is not counted.
    const leftOnCredit = room(
      from.payableTotal,
      await committedAmount(db, orgId, from.id, to.id),
      external,
    );
    const leftOnTarget = room(
      to.payableTotal,
      await creditedAmount(db, orgId, to.id, from.id),
      external,
    );
    const left = Money.min(leftOnCredit, leftOnTarget);
    if (new Money(amount).gt(left)) {
      if (!external) {
        throw new InvalidLinkError(
          "over_credit",
          "The credit exceeds what the documents can take",
          left.toFixed(2),
        );
      }
      amount = null;
    }
  }

  await translateDbError(async () => {
    const insert = db
      .insert(documentLinks)
      .values({ orgId, fromDocumentId, toDocumentId, type, amount });
    await (keepSplit
      ? insert.onConflictDoNothing()
      : insert.onConflictDoUpdate({
          target: [
            documentLinks.fromDocumentId,
            documentLinks.toDocumentId,
            documentLinks.type,
          ],
          set: { amount },
        }));
  });
}
