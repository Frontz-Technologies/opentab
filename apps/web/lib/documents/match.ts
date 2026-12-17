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
import { isUuid } from "./ids";
import { SOURCE_RECORD_KIND } from "./types";
import { matchIssuedInvoice } from "./match-invoice";
import type { Difference } from "./reconcile-types";

export type MatchTarget =
  { type: "expense"; id: string } | { type: "invoice"; id: string };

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

/**
 * Finds the invoice a stored source row belongs to, without changing anything:
 * 1. MARK equals the submission id of an invoice OpenTab sent (`mark`), for a
 *    row of any direction.
 * 2. A transmitted sale is compared with invoices, see `matchIssuedInvoice`.
 * A purchase is not matched to an expense here: `reconcileDocument` decides it
 * and `applyReconciled` writes it. Every query is scoped to `orgId`.
 */
export async function findCanonicalMatch(
  orgId: string,
  inboundDocumentId: string,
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
  return matchRecord(orgId, record);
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
): Promise<CanonicalMatch> {
  const submitted = await findSubmittedInvoice(orgId, record.externalRef);
  if (submitted) {
    return {
      kind: "linked",
      target: { type: "invoice", id: submitted },
      method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
    };
  }
  if (record.direction !== INBOUND_DOCUMENT_DIRECTION.SALE) {
    return { kind: "none" };
  }
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return matchIssuedInvoice(orgId, record, org?.countryCode ?? null);
}
