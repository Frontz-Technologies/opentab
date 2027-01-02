import { and, eq, sql } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  type Document,
  type InboxItem,
} from "@opentab/db/schema";
import { Money, normalizeDocumentNumber } from "@/lib/books";
import { tryFillBillVat } from "./bill-fill";
import { sameMoney } from "./draft-expense";
import { raiseAmountMismatch } from "./amount-mismatch";
import type { Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import type { Difference } from "./reconcile-types";

/**
 * Whether the record's figure is what the bill owes, before or after
 * withholding. When the withheld tax changed, only the figure less it is.
 */
function owes(
  row: InboxItem,
  bill: Document,
  amount: string,
  withheldChanged: boolean,
) {
  const payable = new Money(bill.payableTotal);
  return (
    (!withheldChanged && payable.eq(amount)) ||
    payable.eq(new Money(amount).minus(row.withheldAmount ?? 0))
  );
}

const cardsOf = (orgId: string, rowId: string) =>
  and(
    eq(documentFlags.orgId, orgId),
    eq(documentFlags.inboxItemId, rowId),
    eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
  );

/**
 * What is owed and withheld, the bill's against the record's: the gross figures
 * of the two can agree while these do not. None when neither withholds.
 */
function withheldDifferences(
  row: InboxItem,
  bill: Document,
  amount: string,
): Difference[] | undefined {
  const theirs = new Money(row.withheldAmount ?? "0");
  if (theirs.isZero() && new Money(bill.withholdingTotal).isZero()) return;
  return [
    {
      field: "owed",
      ours: bill.payableTotal,
      theirs: new Money(amount).minus(theirs).toFixed(2),
    },
    {
      field: "withheld",
      ours: bill.withholdingTotal,
      theirs: theirs.toFixed(2),
    },
  ];
}

/**
 * One card per new figure: a figure already asked about is not asked again.
 * `again`: what is owed of that figure changed, so an old answer says nothing.
 */
async function askAbout(
  tx: Tx,
  orgId: string,
  bill: Document,
  row: InboxItem,
  amount: string,
  { again, differences }: { again: boolean; differences: Difference[] },
): Promise<string | null> {
  const [asked] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        cardsOf(orgId, row.id),
        sql`${documentFlags.detailJson}->>'documentAmount' = ${amount}`,
      ),
    )
    .limit(1);
  if (asked && !again) return null;
  await tx.delete(documentFlags).where(cardsOf(orgId, row.id));
  const { id } = await raiseAmountMismatch(tx, orgId, {
    documentId: bill.id,
    inboxItemId: row.id,
    documentAmount: amount,
    canonicalAmount: bill.payableTotal,
    documentVat: row.bookedVat,
    canonicalVat: bill.vatTotal,
    differences: [
      ...(withheldDifferences(row, bill, amount) ?? []),
      ...differences,
    ],
    reason: "source_differs",
  });
  return id;
}

const FIELDS = ["documentNumber", "issueDate", "currency", "kind"] as const;

const sameNumber = (a: string, b: string | null) =>
  normalizeDocumentNumber(a) === normalizeDocumentNumber(b ?? "");

/** Where the record's number, day, currency or kind is not the document's. */
function differencesFrom(document: Document, row: InboxItem): Difference[] {
  const { documentNumber: number, issueDate: date, currency, kind } = row;
  const found: Difference[] = [];
  const add = (
    field: Difference["field"],
    ours: string | null,
    theirs: string,
  ) => found.push({ field, ours, theirs });
  // Our own number reads back as series and number; another one is a number card.
  const own = document.issuer === "opentab";
  if (!own && number && !sameNumber(number, document.number)) {
    add("number", document.number, number);
  }
  if (date && date !== document.issueDate) {
    add("date", document.issueDate, date);
  }
  if (currency && currency !== document.currencyCode) {
    add("currency", document.currencyCode, currency);
  }
  if (kind !== document.kind) add("kind", document.kind, kind);
  return found;
}

const isBill = (document: Document) =>
  document.kind === "bill" || document.kind === "supplier_credit";

/** Which of the record's statements are new since its last read. */
function changedSince(before: InboxItem, row: InboxItem) {
  // Absent and "0.00" both mean that nothing is withheld.
  const withheld = !sameMoney(
    before.withheldAmount ?? "0",
    row.withheldAmount ?? "0",
  );
  return {
    withheld,
    owed: withheld || !sameMoney(before.amount, row.amount),
    vat: !sameMoney(before.bookedVat, row.bookedVat),
    restated: FIELDS.some((c) => before[c] !== null && before[c] !== row[c]),
  };
}

/** VAT the record states and the document, split already or a sale, does not have. */
function vatDifference(document: Document, row: InboxItem): Difference[] {
  const { bookedVat } = row;
  const unsplit = isBill(document) && new Money(document.vatTotal).isZero();
  if (bookedVat === null || unsplit) return [];
  if (sameMoney(bookedVat, document.vatTotal)) return [];
  return [{ field: "vat", ours: document.vatTotal, theirs: bookedVat }];
}

const dropOpenCards = (tx: Tx, orgId: string, rowId: string) =>
  tx
    .delete(documentFlags)
    .where(
      and(
        cardsOf(orgId, rowId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );

/**
 * What a new read of a linked record means for its bill or sale, which the
 * caller has locked. An amount is never changed here: it is asked on a card,
 * and VAT that arrived runs the bill's ordinary fill (a bill with no VAT that
 * cannot take it stays for the to-do list). Returns the card raised.
 */
export async function followOnDocument(
  tx: Tx,
  orgId: string,
  document: Document,
  before: InboxItem,
  row: InboxItem,
  afterLink: AfterLink | undefined,
): Promise<string | null> {
  // A row that stated no amount has nothing to have changed from.
  if (!before.amount || !row.amount || row.reviewReason !== null) return null;
  const changed = changedSince(before, row);
  if (!changed.owed && !changed.vat && !changed.restated) return null;
  const matches = owes(row, document, row.amount, changed.withheld);
  const fill =
    matches && changed.vat && isBill(document) ? afterLink?.prepare(row) : null;
  const filled =
    !!fill && (await tryFillBillVat(tx, orgId, document.id, row, fill));
  const vat = changed.vat && !filled ? vatDifference(document, row) : [];
  const differences = [...differencesFrom(document, row), ...vat];
  // A question goes only when nothing differs from the document any more.
  if (differences.length === 0) {
    if (matches) await dropOpenCards(tx, orgId, row.id);
    if (matches || !changed.owed) return null;
  }
  return askAbout(tx, orgId, document, row, row.amount, {
    again: changed.withheld || changed.restated || vat.length > 0,
    differences,
  });
}
