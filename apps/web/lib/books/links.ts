import { and, eq } from "drizzle-orm";
import { documentLinks, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { committedAmount, creditedAmount, room } from "./credits";
import { InvalidLinkError, translateDbError } from "./errors";
import { canLink, isRecordStatus, type Kind, type LinkType } from "./kinds";
import { Money, minorUnits } from "./money";
import { assertPeriodOpen } from "./period";
import { lockWithLinks } from "./state";

/** What was stored: the amount of the link, null when none (a credit issued elsewhere above its cap). */
export type StoredLink = { toDocumentId: string; amount: string | null };

export type LinkInput = {
  toDocumentId: string;
  type: LinkType;
  amount?: string | null;
};

/**
 * Links a document to others in one call. `amount` (credits only) is the part
 * of the credit note that belongs to the target; null names no split and
 * reduces no balance. The document and every document it is linked to or about
 * to link to are locked in ONE statement ordered by id (`lockWithLinks`), so
 * two credit notes over the same invoices take turns, whatever order they list
 * them in. A caller with several links makes one call, never one call per link.
 * The links are stored in the order given, each checked against the ones before
 * it. Only the date of the linking document is checked against closed periods.
 * Linking the same pair again replaces the amount, or keeps it when no amount
 * is given. A credit note issued elsewhere that goes over a cap is stored with
 * no amount (beyond a 0.05 tolerance).
 */
export async function createDocumentLinks(
  db: Db,
  input: { orgId: string; fromDocumentId: string; links: LinkInput[] },
): Promise<StoredLink[]> {
  const { orgId, fromDocumentId } = input;
  const { doc: from, targets } = await lockWithLinks(
    db,
    orgId,
    fromDocumentId,
    input.links.map((l) => l.toDocumentId),
  );
  const byId = new Map(targets.map((t) => [t.id, t]));
  // Drafts are free; a record stays out of closed periods.
  if (isRecordStatus(from.status)) {
    await assertPeriodOpen(db, orgId, [from.issueDate]);
  }
  const stored: StoredLink[] = [];
  for (const link of input.links) {
    const to = byId.get(link.toDocumentId)!;
    stored.push({
      toDocumentId: to.id,
      amount: await storeLink(db, orgId, from, to, link),
    });
  }
  return stored;
}

/** One link; see createDocumentLinks. */
export const createDocumentLink = async (
  db: Db,
  input: {
    orgId: string;
    fromDocumentId: string;
    toDocumentId: string;
    type: LinkType;
    amount?: string | null;
  },
): Promise<StoredLink> => {
  const [stored] = await createDocumentLinks(db, {
    orgId: input.orgId,
    fromDocumentId: input.fromDocumentId,
    links: [
      {
        toDocumentId: input.toDocumentId,
        type: input.type,
        amount: input.amount,
      },
    ],
  });
  return stored;
};

async function storeLink(
  db: Db,
  orgId: string,
  from: Document,
  to: Document,
  link: LinkInput,
): Promise<string | null> {
  const { type } = link;
  const fromDocumentId = from.id;
  const toDocumentId = to.id;
  const keepSplit = link.amount == null;
  let amount = link.amount ?? null;
  if (!canLink(type, from.kind as Kind, to.kind as Kind)) {
    throw new InvalidLinkError(
      "pair",
      `A ${from.kind} cannot ${type} a ${to.kind}`,
    );
  }
  if (
    type === "credits" &&
    (to.deletedAt !== null || !["issued", "booked"].includes(to.status))
  ) {
    throw new InvalidLinkError(
      to.status === "void" ? "void_document" : "target_state",
      to.status === "void"
        ? "A void document takes no credit"
        : "A credit note links to an issued or booked document",
    );
  }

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

  return translateDbError(async () => {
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
    // Linking again with no amount keeps the stored split.
    const [row] = await db
      .select({ amount: documentLinks.amount })
      .from(documentLinks)
      .where(
        and(
          eq(documentLinks.orgId, orgId),
          eq(documentLinks.fromDocumentId, fromDocumentId),
          eq(documentLinks.toDocumentId, toDocumentId),
          eq(documentLinks.type, type),
        ),
      );
    return row.amount;
  });
}
