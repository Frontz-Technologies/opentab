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
 * Locks all the documents in ONE statement ordered by id, so two credit notes
 * over the same invoices take turns. Several links go in one call, never one
 * call per link.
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
 * The old links go first, so the lines and currency that follow are checked
 * against the links that will be, not the ones that were.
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
 * Locks old and new targets in ONE statement ordered by id. The link amounts
 * may add up to less than the credit total: the rest is a credit without an
 * invoice.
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
