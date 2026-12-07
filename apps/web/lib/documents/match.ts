import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { daysApart, withinDays } from "./date-window";
import { isUuid } from "./ids";
import { SOURCE_RECORD_KIND } from "./types";
import {
  normalizeDocumentNumber,
  normalizeTaxId,
  ownTaxIdPrefixes,
} from "./normalize-number";

const DUPLICATE_WINDOW_DAYS = 7;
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
  | { kind: "amount_mismatch"; target: MatchTarget };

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
 * Rule 4: same total within a week, the number missing on either side. Without
 * a known total (`null`) there is nothing to compare.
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
  record: { currency: string | null; issueDate: string | null },
): T | undefined {
  const { currency, issueDate } = record;
  if (total === null || issueDate === null) return undefined;
  return candidates.find(
    (c) =>
      (number === "" || c.number === "") &&
      cents(c.total) === total &&
      (!currency || c.currencyCode === currency) &&
      withinDays(c.expenseDate, issueDate, DUPLICATE_WINDOW_DAYS),
  );
}

/**
 * Finds the existing expense or invoice a stored source row belongs to,
 * without changing anything. The number is read from the row's
 * `document_number_normalized` column, never from the raw payload.
 * Order, strongest first:
 * 1. MARK equals the submission id of an invoice OpenTab sent (`mark`).
 * 2. Same tax ID, number, total and currency as a received expense dated
 *    within 90 days, the closest in date (`vat_number_amount`). A record
 *    without a date gets `possible_duplicate`, no link.
 * 3. Same tax ID and number within 90 days, different total:
 *    `amount_mismatch`, no link.
 * 4. Same tax ID and total, dates within 7 days, number missing on either
 *    side: `possible_duplicate`, no link.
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

  // Only received documents are compared with expenses.
  if (record.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) {
    return { kind: "none" };
  }
  if (!record.counterpartyTaxId) return { kind: "none" };
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const taxId = normalizeTaxId(record.counterpartyTaxId, org?.countryCode);
  if (!taxId) return { kind: "none" };
  const prefixes = ownTaxIdPrefixes(org?.countryCode);
  // Same steps as normalizeTaxId, in SQL: keep these two in step.
  const cleaned = sql`upper(regexp_replace(${expenses.contactVatNumber}, '[^A-Za-z0-9]', '', 'g'))`;
  const expenseTaxId =
    prefixes.length === 0
      ? cleaned
      : sql`regexp_replace(${cleaned}, ${`^(${prefixes.join("|")})(?=[0-9])`}, '')`;

  const candidates = await db
    .select({
      id: expenses.id,
      expenseDate: expenses.expenseDate,
      total: expenses.total,
      currencyCode: expenses.currencyCode,
      supplierInvoiceNumber: expenses.supplierInvoiceNumber,
    })
    .from(expenses)
    .where(and(eq(expenses.orgId, orgId), sql`${expenseTaxId} = ${taxId}`))
    .orderBy(asc(expenses.createdAt));

  const number = record.documentNumberNormalized ?? "";
  const total = totalToCompare(record.amount, options);
  const withNumbers = candidates.map((c) => ({
    ...c,
    number: normalizeDocumentNumber(c.supplierInvoiceNumber ?? ""),
  }));
  const target = (id: string): MatchTarget => ({ type: "expense", id });

  const sameNumber =
    number === "" ? [] : withNumbers.filter((c) => c.number === number);
  const byNumber = matchByNumber(
    sameNumber,
    (c) =>
      (total === null || cents(c.total) === total) &&
      (!record.currency || c.currencyCode === record.currency),
    record.issueDate,
  );
  if (byNumber) return byNumber;

  const nearDuplicate = findNearDuplicate(withNumbers, number, total, record);
  if (nearDuplicate) {
    return { kind: "possible_duplicate", target: target(nearDuplicate.id) };
  }

  return { kind: "none" };
}
