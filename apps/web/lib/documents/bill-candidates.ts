import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { documents, inboundDocuments, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { DUPLICATE_DAYS, WINDOW_DAYS } from "./decide";
import { money } from "./identity";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import type { DocumentIdentity } from "./reconcile-types";
import { DOCUMENT_READ_KINDS, listedKinds } from "./read-kinds";
import { windowOf } from "./sql-window";
import { taxIdSql } from "./tax-id-sql";

/** The purchase kinds a matching run reads from `document`: none while the gate is closed. */
export const billKinds = (kinds: readonly Kind[] = DOCUMENT_READ_KINDS) =>
  listedKinds("expense", kinds);

/** Identity of a bill or supplier credit; a supplier credit is a credit note, compared unsigned. */
export function identityOfBill(
  d: Pick<
    Document,
    | "kind"
    | "counterpartyName"
    | "counterpartyTaxId"
    | "number"
    | "issueDate"
    | "currencyCode"
    | "payableTotal"
    | "vatTotal"
  >,
  orgCountryCode: string | null | undefined,
): DocumentIdentity {
  const number = normalizeDocumentNumber(d.number ?? "");
  return {
    direction: "purchase",
    docType: d.kind === "supplier_credit" ? "credit_note" : "invoice",
    partyTaxId: normalizeTaxId(d.counterpartyTaxId ?? "", orgCountryCode),
    partyName: d.counterpartyName ?? "",
    number,
    numberText: d.number ?? "",
    bareNumber: number,
    issueDate: d.issueDate,
    currency: d.currencyCode.toUpperCase(),
    amount: money(d.payableTotal),
    bookedVat: money(d.vatTotal),
  };
}

/** The total a bill books with its sign: a supplier credit is negative, as an expense was. */
export const signedTotal = (d: Pick<Document, "kind" | "payableTotal">) =>
  d.kind === "supplier_credit" && Number(d.payableTotal) !== 0
    ? `-${d.payableTotal}`
    : d.payableTotal;

/** Booked, undeleted bills the arriving document may be: the same windows as the expense search. */
export async function loadBills(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
  kinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<Document[]> {
  const wanted: Kind =
    id.docType === "credit_note" ? "supplier_credit" : "bill";
  if (!billKinds(kinds).includes(wanted)) return [];
  const range = windowOf(id.issueDate, WINDOW_DAYS);
  const week = windowOf(id.issueDate, DUPLICATE_DAYS);
  if (!range && id.partyTaxId === "") return [];
  const taxId = taxIdSql(documents.counterpartyTaxId, countryCode);
  const between = (w: NonNullable<typeof range>) =>
    sql`${documents.issueDate} between ${w.from} and ${w.to}`;
  const sameSupplier =
    id.partyTaxId === "" ? undefined : sql`${taxId} = ${id.partyTaxId}`;
  return db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, wanted),
        isNull(documents.deletedAt),
        ne(documents.status, "void"),
        range && week
          ? or(sameSupplier && and(sameSupplier, between(range)), between(week))
          : sameSupplier,
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
}

/** True when `id` is a live bill or supplier credit of the org and the kind is enabled. */
export async function isBill(
  db: Db,
  orgId: string,
  id: string,
  kinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<boolean> {
  const listed = billKinds(kinds);
  if (listed.length === 0) return false;
  const [found] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        inArray(documents.kind, listed),
      ),
    );
  return !!found;
}

/** The ids among `ids` that are bills or supplier credits still booked: not void, not deleted. */
export async function liveBillIds(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.id, ids),
        inArray(documents.kind, [...PURCHASE_KINDS]),
        isNull(documents.deletedAt),
        ne(documents.status, "void"),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * The bill an earlier call of this same document made under this key: the
 * bill, when the document's stored record is linked to it (or has none).
 */
export async function billReplay(
  db: Db,
  orgId: string,
  key: string,
  identity: DocumentIdentity,
  kinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<string | null> {
  const listed = billKinds(kinds);
  if (listed.length === 0) return null;
  const [found] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.importIdempotencyKey, key),
        inArray(documents.kind, listed),
      ),
    );
  if (!found) return null;
  if (!identity.rowId) return found.id;
  const [row] = await db
    .select({ documentId: inboundDocuments.documentId })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, identity.rowId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  return row?.documentId === found.id ? found.id : null;
}
