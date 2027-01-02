import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  documents,
  inboxItems,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_STATUS,
  organisations,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS } from "@/lib/books";
import { canFillBillVat } from "./bill-fill";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { identityOfBill, loadBills } from "./bill-candidates";
import { openFlagOn } from "./claim";
import { decide, WINDOW_DAYS } from "./decide";
import { identityOfRow } from "./identity";
import { normalizeDocumentNumber } from "@/lib/books";
import { hasTaxId } from "./normalize-number";
import type { Candidate, Decision, DocumentIdentity } from "./reconcile-types";
import { loadSaleCandidates } from "./sale-candidates";
import { signedAmount } from "./signed-amount";
import { windowOf } from "./sql-window";
import { documentTaxIdKey, documentTaxIdKeySql } from "./tax-id-key";

export interface ReconcileOptions {
  /** The total and VAT the provider would write on a fill (see `canFillMissingVat`). */
  fillProposal?: { total: string; taxAmount: string };
  /** A stored bill the document itself already is: not compared with. */
  except?: string;
}

type InboxItemRow = typeof inboxItems.$inferSelect;

/** Stored records that nobody has booked yet: not ignored, no target. */
async function loadWaiting(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string,
): Promise<Candidate[]> {
  const range = windowOf(id.issueDate, WINDOW_DAYS);
  if (!range && !hasTaxId(id.partyTaxId)) return [];
  const rows = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.direction, INBOX_ITEM_DIRECTION.PURCHASE),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        isNull(inboxItems.documentId),
        // A flagged record waits for its card; claimRow refuses it as well.
        notExists(openFlagOn(db, orgId)),
        id.docType === "credit_note"
          ? eq(inboxItems.kind, "supplier_credit")
          : ne(inboxItems.kind, "supplier_credit"),
        id.rowId ? ne(inboxItems.id, id.rowId) : undefined,
        range
          ? or(
              isNull(inboxItems.issueDate),
              sql`${inboxItems.issueDate} between ${range.from} and ${range.to}`,
            )
          : sql`${documentTaxIdKeySql(inboxItems.counterpartyTaxId, null, countryCode)} = ${id.partyTaxId}`,
      ),
    );
  return rows.map((r) => ({
    target: { type: "source", id: r.id },
    identity: identityOfRow(r),
  }));
}

/**
 * The target follows the arriving document's side, so a purchase never becomes
 * an invoice nor a sale a bill.
 */
async function loadBooked(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
): Promise<Candidate[]> {
  const same = [
    id.sourceUid ? eq(inboxItems.sourceUid, id.sourceUid) : undefined,
    id.sourceMark ? eq(inboxItems.externalRef, id.sourceMark) : undefined,
  ].filter((c) => c !== undefined);
  if (same.length === 0) return [];
  const type =
    id.direction === INBOX_ITEM_DIRECTION.PURCHASE
      ? "purchase"
      : id.docType === "credit_note"
        ? "credit_note"
        : "invoice";
  const rows = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.direction, id.direction),
        isNotNull(inboxItems.documentId),
        id.rowId ? ne(inboxItems.id, id.rowId) : undefined,
        or(...same),
      ),
    )
    .orderBy(asc(inboxItems.createdAt), asc(inboxItems.id));
  const onDoc = await documentTargets(db, orgId, type, rows);
  return rows.flatMap((r) => {
    const doc = r.documentId ? onDoc.get(r.documentId) : undefined;
    // After a cancellation another MARK is a new sale, whatever its UID.
    if (!doc || (doc.gaveUp && r.externalRef !== id.sourceMark)) return [];
    return [
      {
        target: { type, id: doc.id },
        identity: { ...identityOfRow(r), cancelled: doc.cancelled },
      },
    ];
  });
}

/** The live documents of the arriving kind the rows are booked to; `gaveUp` is a void external sale. */
async function documentTargets(
  db: Db,
  orgId: string,
  type: "purchase" | "invoice" | "credit_note",
  rows: InboxItemRow[],
) {
  const ids = rows.flatMap((r) => (r.documentId ? [r.documentId] : []));
  const kind =
    type === "purchase"
      ? inArray(documents.kind, [...PURCHASE_KINDS])
      : eq(documents.kind, type);
  const found = await db
    .select({
      id: documents.id,
      status: documents.status,
      issuer: documents.issuer,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.id, ids),
        kind,
        isNull(documents.deletedAt),
      ),
    );
  // A void bill is gone, as a deleted expense was; a void sale is cancelled.
  return new Map(
    found
      .filter((d) => type !== "purchase" || d.status !== "void")
      .map(({ id, status, issuer }) => {
        const cancelled = status === "void";
        const gaveUp = cancelled && issuer === "external";
        return [id, { id, cancelled, gaveUp }];
      }),
  );
}

/** The source-record kind whose sign a document type carries. */
const kindOf = (docType: DocumentIdentity["docType"]) =>
  docType === "credit_note" ? "supplier_credit" : null;

/**
 * Bills that carry the arriving number but not its VAT, and may still
 * receive it: the fill the provider is about to write makes them agree.
 */
async function loadFillable(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  bills: Document[],
  proposal: ReconcileOptions["fillProposal"],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!proposal || !bookedVatAgrees({ bookedVat: id.bookedVat }, proposal)) {
    return out;
  }
  for (const b of bills) {
    if (
      id.number !== "" &&
      normalizeDocumentNumber(b.number ?? "") === id.number &&
      signedBillTotal(b) === signedAmount(kindOf(id.docType), proposal.total) &&
      (await canFillBillVat(db, orgId, b))
    ) {
      out.add(b.id);
    }
  }
  return out;
}

/**
 * Read-only: takes no lock, the caller writes. Sales match invoices or credit
 * notes, never bills. Every query is scoped to orgId.
 */
export async function reconcileDocument(
  db: Db,
  orgId: string,
  identity: DocumentIdentity,
  options: ReconcileOptions = {},
): Promise<Decision> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  const countryCode = org.countryCode;
  // Tax IDs are compared the way the org's expenses are.
  identity = {
    ...identity,
    partyTaxId: documentTaxIdKey(identity.partyTaxId, null, countryCode),
  };
  if (identity.direction !== INBOX_ITEM_DIRECTION.PURCHASE) {
    const [sales, booked] = await Promise.all([
      loadSaleCandidates(db, orgId, identity, countryCode),
      loadBooked(db, orgId, identity),
    ]);
    return decide(identity, { booked, pool: sales });
  }
  const [bills, waiting, booked] = await Promise.all([
    loadBills(db, orgId, identity, countryCode),
    loadWaiting(db, orgId, identity, countryCode),
    loadBooked(db, orgId, identity),
  ]);
  const pool: Candidate[] = [
    ...bills
      .filter((b) => b.id !== options.except)
      .map((b) => ({
        target: { type: "purchase" as const, id: b.id },
        identity: identityOfBill(b, countryCode),
      })),
    ...waiting,
  ];
  const fillable = await loadFillable(
    db,
    orgId,
    identity,
    bills,
    options.fillProposal,
  );
  return decide(identity, { booked, pool, fillable });
}
