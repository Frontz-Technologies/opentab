import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { documentLinks, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DocumentNotFoundError, InvalidLinkError } from "./errors";
import { canLink, type Kind, type LinkType } from "./kinds";
import { Money } from "./money";
import { assertPeriodOpen } from "./period";

/**
 * Links two documents. `amount` (credits only) is the part of the credit note
 * that belongs to the target; null names no split and reduces no balance. Locks
 * both documents in id order, so two links on one invoice take turns. Linking
 * the same pair again replaces the amount.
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
  const amount = input.amount ?? null;
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.id, [fromDocumentId, toDocumentId]),
      ),
    )
    .orderBy(documents.id)
    .for("update");
  const from = rows.find((r) => r.id === fromDocumentId);
  const to = rows.find((r) => r.id === toDocumentId);
  if (!from || !to) throw new DocumentNotFoundError();
  if (!canLink(type, from.kind as Kind, to.kind as Kind)) {
    throw new InvalidLinkError(`A ${from.kind} cannot ${type} a ${to.kind}`);
  }
  await assertPeriodOpen(db, orgId, [from.issueDate, to.issueDate]);

  if (amount !== null) {
    if (type !== "credits" || !new Money(amount).gt(0)) {
      throw new InvalidLinkError("Only a credit link has a positive amount");
    }
    if (from.currencyCode !== to.currencyCode) {
      throw new InvalidLinkError("A credit link needs one currency");
    }
    // Other links of the same pair are replaced, so they are not counted.
    const others = and(
      eq(documentLinks.orgId, orgId),
      eq(documentLinks.type, "credits"),
      or(
        ne(documentLinks.fromDocumentId, fromDocumentId),
        ne(documentLinks.toDocumentId, toDocumentId),
      ),
    );
    const [credited] = await db
      .select({ sum: sql<string>`coalesce(sum(${documentLinks.amount}), 0)` })
      .from(documentLinks)
      .where(and(others, eq(documentLinks.fromDocumentId, fromDocumentId)));
    if (new Money(credited.sum).plus(amount).gt(from.payableTotal)) {
      throw new InvalidLinkError("The amounts exceed the credit note's total");
    }
    const [taken] = await db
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
          others,
          eq(documentLinks.toDocumentId, toDocumentId),
          ne(documents.status, "void"),
        ),
      );
    if (new Money(taken.sum).plus(amount).gt(to.payableTotal)) {
      throw new InvalidLinkError("The credits exceed the document's total");
    }
  }

  await db
    .insert(documentLinks)
    .values({ orgId, fromDocumentId, toDocumentId, type, amount })
    .onConflictDoUpdate({
      target: [
        documentLinks.fromDocumentId,
        documentLinks.toDocumentId,
        documentLinks.type,
      ],
      set: { amount },
    });
}
