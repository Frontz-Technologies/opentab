import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { daysApart, withinDays } from "./date-window";
import { isUuid } from "./ids";
import { SOURCE_RECORD_KIND } from "./types";
import { matchIssuedInvoice } from "./match-invoice";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import {
  findSameSupplierWithinWeek,
  purchaseSupplier,
  type PurchaseSupplier,
} from "./purchase";
import { canFillMissingVat } from "./missing-vat";
import { taxIdSql } from "./tax-id-sql";

const DUPLICATE_WINDOW_DAYS = 7;
/** A bare number against one with a series: same supplier, same total, this close. */
const SERIES_WINDOW_DAYS = 90;
/**
 * A supplier may restart its numbers each year, so a number only matches
 * documents dated within 90 days of each other. That covers a late or
 * corrected date and stays far below a year. The record's `issueDate` is
 * compared with `expenses.expenseDate`, which the user can edit.
 */
const NUMBER_MATCH_WINDOW_DAYS = 90;

/** The candidate dated closest to `issueDate`, within `windowDays`. */
function closestInWindow<T extends { expenseDate: string }>(
  candidates: T[],
  issueDate: string,
  windowDays: number,
): T | undefined {
  let best: T | undefined;
  let bestGap = Infinity;
  for (const c of candidates) {
    const gap = daysApart(c.expenseDate, issueDate);
    if (gap <= windowDays && gap < bestGap) {
      best = c;
      bestGap = gap;
    }
  }
  return best;
}

export type MatchTarget =
  | { type: "expense"; id: string }
  | { type: "invoice"; id: string };

export type CanonicalMatch =
  | { kind: "none" }
  | {
      kind: "linked";
      target: MatchTarget;
      method: (typeof INBOUND_DOCUMENT_LINK_METHOD)[keyof typeof INBOUND_DOCUMENT_LINK_METHOD];
    }
  | { kind: "possible_duplicate"; target: MatchTarget }
  | { kind: "amount_mismatch"; target: MatchTarget }
  | { kind: "number_conflict"; target: MatchTarget };

/**
 * Decides on candidates that carry the record's number. Without a record
 * date the window cannot tell a re-send from next year's invoice, so a
 * number match is flagged, never linked.
 */
function matchByNumber<T extends { id: string; expenseDate: string }>(
  sameNumber: T[],
  isExact: (c: T) => boolean,
  issueDate: string | null,
): CanonicalMatch | null {
  const expense = (id: string): MatchTarget => ({ type: "expense", id });
  if (issueDate === null) {
    const exact = sameNumber.find(isExact);
    if (exact) {
      return { kind: "possible_duplicate", target: expense(exact.id) };
    }
    const first = sameNumber[0];
    return first
      ? { kind: "amount_mismatch", target: expense(first.id) }
      : null;
  }
  const exact = closestInWindow(
    sameNumber.filter(isExact),
    issueDate,
    NUMBER_MATCH_WINDOW_DAYS,
  );
  if (exact) {
    return {
      kind: "linked",
      target: expense(exact.id),
      method: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
    };
  }
  const mismatch = closestInWindow(
    sameNumber,
    issueDate,
    NUMBER_MATCH_WINDOW_DAYS,
  );
  return mismatch
    ? { kind: "amount_mismatch", target: expense(mismatch.id) }
    : null;
}

const cents = (value: string) => Number(value).toFixed(2);

/** The total a record is compared by; null when it is unknown. */
function totalToCompare(
  amount: string | null,
  options: { amount?: string | null; amountUnknown?: boolean },
): string | null {
  if (options.amountUnknown) return null;
  return cents(options.amount ?? amount ?? "0");
}

/**
 * Rule 4: same total within a week, the number missing on either side. The
 * expense may also hold the total after withholding (`afterWithholding`).
 * Without a known total (`null`) there is nothing to compare.
 */
function findNearDuplicate<
  T extends {
    id: string;
    expenseDate: string;
    total: string;
    currencyCode: string;
    number: string;
  },
>(
  candidates: T[],
  number: string,
  total: string | null,
  afterWithholding: string | null,
  record: { currency: string | null; issueDate: string | null },
): T | undefined {
  const { currency, issueDate } = record;
  if (total === null || issueDate === null) return undefined;
  return candidates.find(
    (c) =>
      (number === "" || c.number === "") &&
      (cents(c.total) === total || cents(c.total) === afterWithholding) &&
      (!currency || c.currencyCode === currency) &&
      withinDays(c.expenseDate, issueDate, DUPLICATE_WINDOW_DAYS),
  );
}

/**
 * A bare number ("12") and the same number with a series ("TPY12"): the longer
 * one ends with the shorter, and the character before it is not a digit
 * ("112" is another bill than "12"). Both are normalised.
 */
function isSeriesOf(bare: string, other: string): boolean {
  if (bare === "" || other === "" || bare === other) return false;
  const [short, long] =
    bare.length < other.length ? [bare, other] : [other, bare];
  if (!/^\d+$/.test(short) || !long.endsWith(short)) return false;
  return !/\d/.test(long[long.length - short.length - 1] ?? "");
}

/** Rule: a bare number against one with a series, same total and a close date. */
function findSeriesMatch<
  T extends {
    id: string;
    expenseDate: string;
    total: string;
    currencyCode: string;
    number: string;
  },
>(
  candidates: T[],
  number: string,
  total: string | null,
  record: { currency: string | null; issueDate: string | null },
): T | undefined {
  const { currency, issueDate } = record;
  if (total === null || issueDate === null) return undefined;
  return candidates.find(
    (c) =>
      isSeriesOf(number, c.number) &&
      cents(c.total) === total &&
      (!currency || c.currencyCode === currency) &&
      withinDays(c.expenseDate, issueDate, SERIES_WINDOW_DAYS),
  );
}

/** The record's amount minus its withheld part (as `cents` text), or null when nothing was withheld. */
function amountAfterWithholding(record: {
  amount: string | null;
  rawPayloadJson: unknown;
}): string | null {
  const withheld = (
    record.rawPayloadJson as {
      invoiceSummary?: { totalWithheldAmount?: unknown };
    } | null
  )?.invoiceSummary?.totalWithheldAmount;
  if (
    typeof withheld !== "string" ||
    !/^\d{1,13}(\.\d{1,2})?$/.test(withheld)
  ) {
    return null;
  }
  const rest = Number(record.amount ?? "0") - Number(withheld);
  return Number(withheld) > 0 && rest >= 0 ? rest.toFixed(2) : null;
}

/** An AADE amount as integer cents, or null when it is not one. */
function amountCents(value: unknown): number | null {
  return typeof value === "string" && /^\d{1,13}(\.\d{1,2})?$/.test(value)
    ? Math.round(Number(value) * 100)
    : null;
}

/**
 * Whether the record's payload can be built into expense lines: the shape
 * the builder guards, and the rule that the lines add up to the summary
 * within a cent. Mirrored here so this module does not import the builder;
 * a payload that fails it can never fill a missing VAT.
 */
function payloadBuildable(raw: unknown): boolean {
  const p = raw as {
    invoiceDetails?: unknown;
    invoiceSummary?: { totalNetValue?: unknown; totalVatAmount?: unknown };
    invoiceHeader?: unknown;
  } | null;
  if (
    !p ||
    typeof p !== "object" ||
    !Array.isArray(p.invoiceDetails) ||
    p.invoiceDetails.length === 0 ||
    !p.invoiceSummary ||
    !p.invoiceHeader
  ) {
    return false;
  }
  let net = 0;
  let vat = 0;
  for (const line of p.invoiceDetails as {
    netValue?: unknown;
    vatAmount?: unknown;
  }[]) {
    const lineNet = amountCents(line.netValue);
    const lineVat = amountCents(line.vatAmount);
    if (lineNet === null || lineVat === null) return false;
    net += lineNet;
    vat += lineVat;
  }
  const summaryNet = amountCents(p.invoiceSummary.totalNetValue);
  const summaryVat = amountCents(p.invoiceSummary.totalVatAmount);
  return (
    summaryNet !== null &&
    summaryVat !== null &&
    Math.abs(net - summaryNet) <= 1 &&
    Math.abs(vat - summaryVat) <= 1
  );
}

/**
 * The same number, total and date as an expense whose supplier VAT number is
 * missing on one side: the tax ID cannot tell them apart, the number can. A
 * record without a VAT number looks at every expense of that total; one with
 * a VAT number looks only at expenses that have none. Needs a number, a total
 * and a date, and only ever raises a flag.
 */
async function findSameBillWithoutVatNumber(
  orgId: string,
  record: { issueDate: string | null; currency: string | null },
  taxId: string,
  number: string,
  total: string | null,
): Promise<string | undefined> {
  if (number === "" || total === null || record.issueDate === null) {
    return undefined;
  }
  const rows = await db
    .select({
      id: expenses.id,
      expenseDate: expenses.expenseDate,
      currencyCode: expenses.currencyCode,
      supplierInvoiceNumber: expenses.supplierInvoiceNumber,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        sql`${expenses.total}::numeric = ${total}::numeric`,
        // A supplier credit note (negative) is never a copy of a document.
        sql`${expenses.total}::numeric >= 0`,
        taxId
          ? sql`btrim(coalesce(${expenses.contactVatNumber}, '')) = ''`
          : undefined,
      ),
    )
    .limit(200);
  const issueDate = record.issueDate;
  return rows.find(
    (c) =>
      normalizeDocumentNumber(c.supplierInvoiceNumber ?? "") === number &&
      (!record.currency || c.currencyCode === record.currency) &&
      withinDays(c.expenseDate, issueDate, DUPLICATE_WINDOW_DAYS),
  )?.id;
}

/**
 * Finds the existing expense or invoice a stored source row belongs to,
 * without changing anything. The number is read from the row's
 * `document_number_normalized` column, never from the raw payload.
 * Order, strongest first:
 * 1. MARK equals the submission id of an invoice OpenTab sent (`mark`).
 * 2. Same tax ID, number, total and currency as a received expense dated
 *    within 90 days, the closest in date (`vat_number_amount`), and the same
 *    VAT when the record states it (`bookedVat`; an expense with no VAT yet
 *    counts as not stated). A record without a date gets
 *    `possible_duplicate`, no link.
 * 3. Same tax ID and number within 90 days, different total or different
 *    VAT: `amount_mismatch`, no link.
 * 4. Same tax ID and total, dates within 7 days, number missing on either
 *    side: `possible_duplicate`, no link.
 * 5. A transmitted sale is compared with invoices instead, see
 *    `matchIssuedInvoice`. A transmitted purchase (the business is the buyer)
 *    takes rules 2 to 4 with its issuer as supplier, then:
 * 6. Any expense of the same supplier (name or tax ID) within 7 days, whatever
 *    the total or currency: `possible_duplicate`, no link.
 * Anything weaker is `none`. Every query is scoped to `orgId`.
 */
export async function findCanonicalMatch(
  orgId: string,
  inboundDocumentId: string,
  options: {
    /** A total to compare instead of the row's, for a row that is not read yet. */
    amount?: string | null;
    /**
     * No total is known (a file nobody could read): the supplier's tax ID and
     * the document number decide, and the total is not compared. Without a
     * number nothing can match.
     */
    amountUnknown?: boolean;
  } = {},
): Promise<CanonicalMatch> {
  if (!isUuid(inboundDocumentId)) return { kind: "none" };
  const [record] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  if (!record) return { kind: "none" };
  // A credit note reverses an invoice; it is never the invoice itself.
  if (record.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) return { kind: "none" };

  const match = await matchRecord(orgId, record, options);
  // A record that needs a person never links (the stored reason is the gate
  // here; other paths still ask `purchaseNeedsPerson` until the next part).
  // What it matched stays as a candidate for the person to look at.
  return record.reviewReason !== null && match.kind === "linked"
    ? { kind: "possible_duplicate", target: match.target }
    : match;
}

/** The matching rules for one stored record (see `findCanonicalMatch`). */
async function matchRecord(
  orgId: string,
  record: InboundDocument,
  options: { amount?: string | null; amountUnknown?: boolean },
): Promise<CanonicalMatch> {
  const [submission] = await db
    .select({ invoiceId: countryIntegrationSubmissions.invoiceId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, record.externalRef ?? ""),
        isNotNull(countryIntegrationSubmissions.invoiceId),
      ),
    )
    .limit(1);
  if (submission?.invoiceId) {
    return {
      kind: "linked",
      target: { type: "invoice", id: submission.invoiceId },
      method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
    };
  }

  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  // Issued documents are compared with invoices, received ones with expenses.
  // A transmitted purchase is a received document: its supplier is the issuer
  // (the stored counterparty may still be the business).
  const purchase = await purchaseSupplier(record);
  if (
    record.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !purchase
  ) {
    return matchIssuedInvoice(orgId, record, org?.countryCode);
  }
  // A file with no supplier VAT number can still be told by number and total.
  const taxId = supplierTaxIdOf(record, purchase, org?.countryCode);
  const expenseTaxId = taxIdSql(expenses.contactVatNumber, org?.countryCode);

  const candidates = taxId
    ? await db
        .select({
          id: expenses.id,
          expenseDate: expenses.expenseDate,
          total: expenses.total,
          taxAmount: expenses.taxAmount,
          currencyCode: expenses.currencyCode,
          supplierInvoiceNumber: expenses.supplierInvoiceNumber,
          createdAt: expenses.createdAt,
          updatedAt: expenses.updatedAt,
        })
        .from(expenses)
        .where(
          and(
            eq(expenses.orgId, orgId),
            sql`${expenseTaxId} = ${taxId}`,
            sql`${expenses.total}::numeric >= 0`,
          ),
        )
        .orderBy(asc(expenses.createdAt))
    : [];

  const number = record.documentNumberNormalized ?? "";
  const total = totalToCompare(record.amount, options);
  const withNumbers = candidates.map((c) => ({
    ...c,
    number: normalizeDocumentNumber(c.supplierInvoiceNumber ?? ""),
  }));
  const target = (id: string): MatchTarget => ({ type: "expense", id });

  const sameNumber =
    number === "" ? [] : withNumbers.filter((c) => c.number === number);
  // An expense the link will fill (no VAT yet, untouched) takes the record's
  // VAT, the VAT the document books (input or output by direction). The link
  // is undone and flagged when the fill does not give it. A payload that
  // cannot be built gives no fill, so no candidate is fillable.
  const noVatYet = new Set<string>();
  const fillable =
    record.bookedVat !== null && payloadBuildable(record.rawPayloadJson);
  for (const c of fillable ? sameNumber : []) {
    if (await canFillMissingVat(db, orgId, c)) noVatYet.add(c.id);
  }
  const byNumber = matchByNumber(
    sameNumber,
    (c) =>
      (total === null || cents(c.total) === total) &&
      (noVatYet.has(c.id) || bookedVatAgrees(record, c)) &&
      (!record.currency || c.currencyCode === record.currency),
    record.issueDate,
  );
  if (byNumber) return byNumber;

  const duplicate = await findDuplicateId({
    orgId,
    record,
    taxId,
    number,
    total,
    withNumbers,
    purchase,
    countryCode: org?.countryCode,
  });
  return duplicate
    ? { kind: "possible_duplicate", target: target(duplicate) }
    : { kind: "none" };
}

/** The normalised supplier tax ID, or "" when there is none. A purchase's supplier is its issuer. */
function supplierTaxIdOf(
  record: InboundDocument,
  purchase: PurchaseSupplier | null,
  countryCode: string | null | undefined,
): string {
  const raw = purchase ? purchase.taxId : record.counterpartyTaxId;
  return raw ? normalizeTaxId(raw, countryCode) : "";
}

/**
 * The expense a record may be a copy of, when the number gave no sure match.
 * For a purchase, last: any expense of the same supplier within a week,
 * whatever the total, since the same bill may arrive typed in, mailed, or in
 * another currency.
 */
async function findDuplicateId(c: {
  orgId: string;
  record: InboundDocument;
  taxId: string;
  number: string;
  total: string | null;
  withNumbers: Parameters<typeof findSeriesMatch>[0];
  purchase: PurchaseSupplier | null;
  countryCode: string | null | undefined;
}): Promise<string | undefined> {
  const { orgId, record, taxId, number, total, withNumbers, purchase } = c;
  // The record's amount is what the document cost; a typed-in expense may hold
  // what was paid after withholding.
  const afterWithholding = amountAfterWithholding(record);
  return (
    (await findSameBillWithoutVatNumber(orgId, record, taxId, number, total)) ??
    findSeriesMatch(withNumbers, number, total, record)?.id ??
    findNearDuplicate(withNumbers, number, total, afterWithholding, record)
      ?.id ??
    (purchase
      ? await findSameSupplierWithinWeek(orgId, record, purchase, c.countryCode)
      : undefined)
  );
}
