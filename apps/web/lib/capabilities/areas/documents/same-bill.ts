import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { contacts, documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  computeDocument,
  counterpartyPreview,
  totalsFromRows,
  type LineInput,
} from "@/lib/books";
import {
  contactNameKey,
  identityFromFields,
  normalizeDocumentNumber,
  reconcileDocument,
  type Decision,
} from "@/lib/documents";

/** What the input of `create_bill` says about the bill that is about to be booked. */
export type NewBill = {
  contactId?: string | null;
  counterpartyName?: string | null;
  counterpartyTaxId?: string | null;
  number?: string | null;
  issueDate: string;
  currencyCode: string;
  pricesIncludeTax?: boolean;
  amountsMode?: "computed" | "recorded";
  lines: unknown[];
};

/** The total the bill will have; null when the lines do not add up, which the write then refuses. */
function totalOf(bill: NewBill): string | null {
  const lines = (bill.lines as LineInput[]).map((l, i) => ({
    ...l,
    position: i + 1,
  }));
  try {
    return bill.amountsMode === "recorded"
      ? totalsFromRows(lines as never).payableTotal
      : computeDocument({
          currency: bill.currencyCode,
          pricesIncludeTax: bill.pricesIncludeTax ?? false,
          lines,
        }).totals.payableTotal;
  } catch {
    return null;
  }
}

/** The booked documents a decision points at; a stored record nobody booked is none. */
function bookedIds(decision: Decision): string[] {
  const targets =
    decision.kind === "link"
      ? [decision.target]
      : decision.kind === "review"
        ? decision.candidates
        : decision.suggestion
          ? [
              {
                type: "expense" as const,
                id: decision.suggestion.expenseId,
                document: decision.suggestion.document,
              },
            ]
          : [];
  return targets.flatMap((t) => ("document" in t && t.document ? [t.id] : []));
}

/**
 * Bills of the same supplier name and number, whatever their total, where the
 * tax IDs cannot settle it because one side has none. Only for this warning:
 * the shared matcher does not decide on a name.
 */
async function sameNameAndNumber(
  db: Db,
  orgId: string,
  bill: { number?: string | null; name?: string | null; taxId: string | null },
): Promise<string[]> {
  if (!bill.number || !bill.name) return [];
  const number = normalizeDocumentNumber(bill.number);
  const name = contactNameKey(bill.name);
  const rows = await db
    .select({
      id: documents.id,
      number: documents.number,
      name: documents.counterpartyName,
      taxId: documents.counterpartyTaxId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, "bill"),
        isNotNull(documents.number),
        isNull(documents.voidedAt),
        isNull(documents.deletedAt),
      ),
    );
  return rows
    .filter(
      (r) =>
        !(bill.taxId && r.taxId) &&
        normalizeDocumentNumber(r.number!) === number &&
        contactNameKey(r.name ?? "") === name,
    )
    .map((r) => r.id);
}

/**
 * The bills the books may already have for this one, as one line of text; null
 * when there is none. The same search a typed expense goes through. Call it
 * before the write, so the new bill cannot match itself.
 */
export async function sameBills(
  db: Db,
  orgId: string,
  bill: NewBill,
): Promise<string | null> {
  const [org] = await db
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const [contact] = bill.contactId
    ? await db
        .select({ name: contacts.displayName })
        .from(contacts)
        .where(and(eq(contacts.orgId, orgId), eq(contacts.id, bill.contactId)))
    : [];
  const supplier = await counterpartyPreview(db, orgId, {
    contactId: bill.contactId ?? null,
    counterpartyTaxId: bill.counterpartyTaxId ?? null,
    counterpartyCountry: null,
    counterpartyDetails: null,
  } as never);
  const partyName = bill.counterpartyName ?? contact?.name;
  const decision = await reconcileDocument(
    db,
    orgId,
    identityFromFields(
      {
        direction: "purchase",
        docType: "invoice",
        partyTaxId: supplier.counterpartyTaxId,
        partyName,
        number: bill.number,
        issueDate: bill.issueDate,
        currency: bill.currencyCode,
        amount: totalOf(bill),
      },
      org?.country ?? null,
    ),
  );
  const ids = [
    ...bookedIds(decision),
    ...(await sameNameAndNumber(db, orgId, {
      number: bill.number,
      name: partyName,
      taxId: supplier.counterpartyTaxId ?? null,
    })),
  ];
  if (ids.length === 0) return null;
  const rows = await db
    .select({
      number: documents.number,
      issueDate: documents.issueDate,
      total: documents.payableTotal,
      currency: documents.currencyCode,
    })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)))
    .orderBy(documents.issueDate, documents.id);
  return (
    rows
      .map((r) =>
        [r.number, r.issueDate, `${r.total} ${r.currency}`]
          .filter(Boolean)
          .join(" · "),
      )
      .join("; ") || null
  );
}
