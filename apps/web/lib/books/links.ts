import { and, eq } from "drizzle-orm";
import { documentLinks, documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  assertOwnTarget,
  committedAmount,
  creditedAmount,
  isFromSource,
  room,
} from "./credits";
import { InvalidLinkError, translateDbError } from "./errors";
import {
  CREDIT_KINDS,
  canLink,
  isRecordStatus,
  type Kind,
  type LinkType,
} from "./kinds";
import { Money, minorUnits } from "./money";
import { assertPeriodOpen } from "./period";
import { lockWithLinks, requireAction } from "./state";
import { nextUpdatedAt } from "./version";

/** What was stored: the amount of the link, null when none (a credit issued elsewhere above its cap). */
export type StoredLink = { toDocumentId: string; amount: string | null };

export type LinkInput = {
  toDocumentId: string;
  type: LinkType;
  amount?: string | null;
};

/** The locked target of a link; a document is never its own target, so a link to itself finds none. */
function targetOf(byId: Map<string, Document>, id: string): Document {
  const to = byId.get(id);
  if (!to)
    throw new InvalidLinkError("pair", "A document is not linked to itself");
  return to;
}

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
 * is given. A credit read from a source that goes over a cap is stored with no
 * amount (beyond a 0.05 tolerance); a typed one is refused (`isFromSource`).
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
    const to = targetOf(byId, link.toDocumentId);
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
  if (type === "credits") await assertOwnTarget(db, from, to);
  if (
    type === "credits" &&
    (to.deletedAt !== null || !isRecordStatus(to.status))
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
    const external = isFromSource(from);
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

/**
 * The first half of replacing a draft credit note's links (the caller holds the
 * locks): the checks, then the old links removed, so the lines and currency
 * that follow are checked against the links that will be, not the ones that were.
 */
export async function clearCreditLinks(
  db: Db,
  credit: Document,
  links: { toDocumentId: string; amount?: string | null }[],
): Promise<void> {
  if (!CREDIT_KINDS.includes(credit.kind as Kind)) {
    throw new InvalidLinkError("pair", `A ${credit.kind} is no credit note`);
  }
  await requireAction(db, credit, "update");
  const ids = links.map((l) => l.toDocumentId);
  if (new Set(ids).size !== ids.length) {
    throw new InvalidLinkError("pair", "A document is linked once");
  }
  if (links.length > 1 && links.some((l) => l.amount == null)) {
    throw new InvalidLinkError(
      "amount_required",
      "Several links need an amount each",
    );
  }
  await db
    .delete(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, credit.orgId),
        eq(documentLinks.fromDocumentId, credit.id),
        eq(documentLinks.type, "credits"),
      ),
    );
}

/**
 * The second half: stores the links in order against the credit as it is now
 * (read again, as its lines and currency may just have changed).
 */
export async function storeCreditLinks(
  db: Db,
  orgId: string,
  creditId: string,
  targets: Document[],
  links: { toDocumentId: string; amount?: string | null }[],
): Promise<StoredLink[]> {
  const [credit] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, creditId)));
  const byId = new Map(targets.map((t) => [t.id, t]));
  const stored: StoredLink[] = [];
  for (const link of links) {
    const to = targetOf(byId, link.toDocumentId);
    if (
      links.length === 1 &&
      link.amount == null &&
      new Money(credit.payableTotal).isZero()
    ) {
      throw new InvalidLinkError(
        "credit_empty",
        "A credit note with no lines has no amount to link",
      );
    }
    const amount =
      links.length === 1 ? (link.amount ?? credit.payableTotal) : link.amount;
    stored.push({
      toDocumentId: to.id,
      amount: await storeLink(db, orgId, credit, to, {
        ...link,
        type: "credits",
        amount,
      }),
    });
  }
  return stored;
}

/**
 * Sets ALL credit links of a draft credit note in one call: the links not
 * listed are removed, the listed ones stored in order, each checked against the
 * ones before it. The credit and every document it linked to or now links to are
 * locked in ONE statement ordered by id. One link without an amount takes the
 * credit's whole payable total; several links need an amount each, and their
 * sum may stay below the total (the rest is a credit without an invoice).
 */
export async function setCreditLinks(
  db: Db,
  input: {
    orgId: string;
    creditId: string;
    links: { toDocumentId: string; amount?: string | null }[];
  },
): Promise<StoredLink[]> {
  const { orgId, links } = input;
  const { doc: credit, targets } = await lockWithLinks(
    db,
    orgId,
    input.creditId,
    links.map((l) => l.toDocumentId),
  );
  await clearCreditLinks(db, credit, links);
  const stored = await storeCreditLinks(db, orgId, credit.id, targets, links);
  await db
    .update(documents)
    .set({ updatedAt: nextUpdatedAt(credit.updatedAt) })
    .where(and(eq(documents.orgId, orgId), eq(documents.id, credit.id)));
  return stored;
}
