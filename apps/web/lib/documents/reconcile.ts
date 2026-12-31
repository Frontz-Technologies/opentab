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
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_STATUS,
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
import { decide, DUPLICATE_DAYS, WINDOW_DAYS } from "./decide";
import { identityOfRow } from "./identity";
import { normalizeDocumentNumber } from "@/lib/books";
import { hasTaxId } from "./normalize-number";
import type { Candidate, Decision, DocumentIdentity } from "./reconcile-types";
import { loadSaleCandidates } from "./sale-candidates";
import { SOURCE_RECORD_KIND } from "./types";
import { signedAmount } from "./signed-amount";
import { windowOf } from "./sql-window";
import { documentTaxIdKey, documentTaxIdKeySql } from "./tax-id-key";

export interface ReconcileOptions {
  /** Documents of the same batch not stored yet; a match names `{ type: "pending", index }`. */
  pending?: DocumentIdentity[];
  /** The total and VAT the provider would write on a fill (see `canFillMissingVat`). */
  fillProposal?: { total: string; taxAmount: string };
  /** A stored bill the document itself already is: not compared with. */
  except?: string;
}

type InboundDocumentRow = typeof inboundDocuments.$inferSelect;

/** Stored records that nobody has booked yet: not ignored, no target. */
async function loadWaiting(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
): Promise<Candidate[]> {
  const range = windowOf(id.issueDate, WINDOW_DAYS);
  if (!range && !hasTaxId(id.partyTaxId)) return [];
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.direction, INBOUND_DOCUMENT_DIRECTION.PURCHASE),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        isNull(inboundDocuments.documentId),
        // A flagged record waits for its card; claimRow refuses it as well.
        notExists(openFlagOn(db, orgId)),
        id.docType === "credit_note"
          ? eq(inboundDocuments.kind, SOURCE_RECORD_KIND.CREDIT_NOTE)
          : ne(inboundDocuments.kind, SOURCE_RECORD_KIND.CREDIT_NOTE),
        id.rowId ? ne(inboundDocuments.id, id.rowId) : undefined,
        range
          ? or(
              isNull(inboundDocuments.issueDate),
              sql`${inboundDocuments.issueDate} between ${range.from} and ${range.to}`,
            )
          : sql`${documentTaxIdKeySql(inboundDocuments.counterpartyTaxId, null, countryCode)} = ${id.partyTaxId}`,
      ),
    );
  return rows.map((r) => ({
    target: { type: "source", id: r.id },
    identity: identityOfRow(r),
  }));
}

/**
 * Records with UID or MARK already booked as expense, invoice or credit note:
 * the target follows the arriving document, so a purchase never becomes an
 * invoice nor a sale an expense.
 */
async function loadBooked(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
): Promise<Candidate[]> {
  const same = [
    id.sourceUid ? eq(inboundDocuments.sourceUid, id.sourceUid) : undefined,
    id.sourceMark ? eq(inboundDocuments.externalRef, id.sourceMark) : undefined,
  ].filter((c) => c !== undefined);
  if (same.length === 0) return [];
  const type =
    id.direction === INBOUND_DOCUMENT_DIRECTION.PURCHASE
      ? "expense"
      : id.docType === "credit_note"
        ? "credit_note"
        : "invoice";
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.direction, id.direction),
        isNotNull(inboundDocuments.documentId),
        id.rowId ? ne(inboundDocuments.id, id.rowId) : undefined,
        or(...same),
      ),
    )
    .orderBy(asc(inboundDocuments.createdAt), asc(inboundDocuments.id));
  const onDoc = await documentTargets(db, orgId, type, rows);
  return rows.flatMap((r) => {
    const targetId = r.documentId;
    return targetId && onDoc.has(targetId)
      ? [
          {
            target: { type, id: targetId },
            identity: {
              ...identityOfRow(r),
              cancelled: onDoc.get(targetId) ?? false,
            },
          },
        ]
      : [];
  });
}

/** The live documents of the arriving kind the rows are booked to, each with whether it is void. */
async function documentTargets(
  db: Db,
  orgId: string,
  type: "expense" | "invoice" | "credit_note",
  rows: InboundDocumentRow[],
): Promise<Map<string, boolean>> {
  const ids = rows.flatMap((r) => (r.documentId ? [r.documentId] : []));
  const kind =
    type === "expense"
      ? inArray(documents.kind, [...PURCHASE_KINDS])
      : eq(documents.kind, type);
  const found = await db
    .select({ id: documents.id, status: documents.status })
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
      .filter((d) => type !== "expense" || d.status !== "void")
      .map((d) => [d.id, d.status === "void"]),
  );
}

/** The source-record kind whose sign a document type carries. */
const kindOf = (docType: DocumentIdentity["docType"]) =>
  docType === "credit_note" ? SOURCE_RECORD_KIND.CREDIT_NOTE : null;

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
 * Decides what an arriving document is: link, review, or new. Read-only: takes
 * no lock and never submits; the caller writes. Sales match invoices or credit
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
  const pending = (options.pending ?? []).map((p, index) => ({
    target: { type: "pending" as const, index },
    identity: p,
  }));
  if (identity.direction !== INBOUND_DOCUMENT_DIRECTION.PURCHASE) {
    const [sales, booked] = await Promise.all([
      loadSaleCandidates(db, orgId, identity, countryCode),
      loadBooked(db, orgId, identity),
    ]);
    return decide(identity, { booked, pool: [...sales, ...pending] });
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
        target: { type: "expense" as const, id: b.id },
        identity: identityOfBill(b, countryCode),
      })),
    ...waiting,
    ...pending,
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
