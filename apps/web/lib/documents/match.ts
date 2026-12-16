import { and, eq, isNotNull } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_LINK_METHOD,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { identityOfRow } from "./identity";
import { isUuid } from "./ids";
import { SOURCE_RECORD_KIND } from "./types";
import { matchIssuedInvoice } from "./match-invoice";
import { isTransmittedPurchase } from "./purchase";
import { reconcileDocument } from "./reconcile";
import type { Decision, Difference, Target } from "./reconcile-types";

export type MatchTarget =
  | { type: "expense"; id: string }
  | { type: "invoice"; id: string };

type LinkMethod =
  (typeof INBOUND_DOCUMENT_LINK_METHOD)[keyof typeof INBOUND_DOCUMENT_LINK_METHOD];

export type CanonicalMatch =
  | { kind: "none" }
  | {
      kind: "linked";
      target: { type: "expense"; id: string };
      method: LinkMethod;
      orgCountryCode?: never;
    }
  | {
      kind: "linked";
      target: { type: "invoice"; id: string };
      method: Exclude<
        LinkMethod,
        typeof INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT
      >;
      orgCountryCode?: never;
    }
  | {
      /** The sale match: the country its tax IDs were compared in, for the check under the lock. */
      kind: "linked";
      target: { type: "invoice"; id: string };
      method: typeof INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT;
      orgCountryCode: string | null;
    }
  | {
      kind: "possible_duplicate";
      target: MatchTarget;
      /** What differs, when the decision was a review; the flag stores it. */
      differences?: Difference[];
    }
  | {
      kind: "amount_mismatch";
      target: MatchTarget;
      differences?: Difference[];
    }
  | { kind: "number_conflict"; target: MatchTarget };

const METHOD_OF_VIA = {
  uid: INBOUND_DOCUMENT_LINK_METHOD.UID,
  mark: INBOUND_DOCUMENT_LINK_METHOD.MARK,
  number_amount: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
} as const satisfies Record<
  Extract<Decision, { kind: "link" }>["via"],
  LinkMethod
>;

/** The first target that is an expense: a flag needs something to point at. */
function firstExpense(targets: Target[]): MatchTarget | null {
  const t = targets.find((c) => c.type === "expense");
  return t && t.type === "expense" ? { type: "expense", id: t.id } : null;
}

/**
 * The decision as today's match result. A link or review that names only a
 * waiting record has no expense to link or flag against: it maps to
 * `kind: "none"`, so the caller drafts a new expense. That cannot happen
 * while the callers leave waiting records out of the comparison; the adapter
 * is replaced when the one write path can link two records.
 */
export function canonicalFromDecision(
  decision: Decision,
  options: { holdSuggestion?: boolean } = {},
): CanonicalMatch {
  if (decision.kind === "link") {
    return decision.target.type === "expense"
      ? {
          kind: "linked",
          target: { type: "expense", id: decision.target.id },
          method: METHOD_OF_VIA[decision.via],
        }
      : { kind: "none" };
  }
  if (decision.kind === "review") {
    const target = firstExpense(decision.candidates);
    if (!target) return { kind: "none" };
    const differs =
      decision.reason === "values_differ" ||
      decision.reason === "source_differs";
    return {
      kind: differs ? "amount_mismatch" : "possible_duplicate",
      target,
      differences: decision.differences,
    };
  }
  // A suggestion is only a card from the next part; until then it holds the
  // record, so nothing is booked twice.
  return decision.suggestion && options.holdSuggestion
    ? {
        kind: "possible_duplicate",
        target: { type: "expense", id: decision.suggestion.expenseId },
      }
    : { kind: "none" };
}

/**
 * Finds the existing expense or invoice a stored source row belongs to,
 * without changing anything. A purchase (received, or a transmitted one the
 * business made as buyer) is decided by `reconcileDocument`, from the row's
 * stored columns only. Before that:
 * 1. MARK equals the submission id of an invoice OpenTab sent (`mark`).
 * 2. A transmitted sale is compared with invoices instead, see
 *    `matchIssuedInvoice`.
 * Every query is scoped to `orgId`.
 */
export async function findCanonicalMatch(
  orgId: string,
  inboundDocumentId: string,
  options: {
    /** A total to compare instead of the row's, for a row that is not read yet. */
    amount?: string | null;
    /**
     * No total is known (a file nobody could read): the supplier's tax ID and
     * the document number decide, and the total is not compared.
     */
    amountUnknown?: boolean;
    /** The total and VAT the provider would write on a fill. */
    fillProposal?: { total: string; taxAmount: string };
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
  return matchRecord(orgId, record, options);
}

/** The invoice OpenTab sent under this MARK, if any. */
export async function findSubmittedInvoice(
  orgId: string,
  mark: string | null,
): Promise<string | null> {
  const [submission] = await db
    .select({ invoiceId: countryIntegrationSubmissions.invoiceId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, mark ?? ""),
        isNotNull(countryIntegrationSubmissions.invoiceId),
      ),
    )
    .limit(1);
  return submission?.invoiceId ?? null;
}

async function matchRecord(
  orgId: string,
  record: InboundDocument,
  options: {
    amount?: string | null;
    amountUnknown?: boolean;
    fillProposal?: { total: string; taxAmount: string };
  },
): Promise<CanonicalMatch> {
  const submitted = await findSubmittedInvoice(orgId, record.externalRef);
  if (submitted) {
    return {
      kind: "linked",
      target: { type: "invoice", id: submitted },
      method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
    };
  }
  if (record.direction === INBOUND_DOCUMENT_DIRECTION.SALE) {
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    return matchIssuedInvoice(orgId, record, org?.countryCode ?? null);
  }
  const identity = identityOfRow(record);
  // A file nobody read compares the saved total, or none.
  const amount = options.amountUnknown
    ? null
    : options.amount
      ? Math.abs(Number(options.amount)).toFixed(2)
      : identity.amount;
  const decision = await reconcileDocument(
    orgId,
    { ...identity, amount },
    { fillProposal: options.fillProposal, includeWaiting: false },
  );
  // Only a purchase the business made as buyer is held for a suggestion today.
  return canonicalFromDecision(decision, {
    holdSuggestion: isTransmittedPurchase(record),
  });
}
