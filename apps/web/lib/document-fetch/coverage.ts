import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_PDF_STATE as STATE,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/documents";

export interface PdfCoverage {
  /** Linked documents that have a provider link, not counting those where the user's own file won. */
  withLink: number;
  fetched: number;
  /** Not looked at yet, or waiting for a retry. */
  pending: number;
  failed: number;
  unavailable: Record<string, number>;
  blocked: Record<string, number>;
  /** Hosts that most often gave a page without a PDF or a login page. */
  topHosts: { host: string; count: number }[];
}

const LINKED = [
  INBOUND_DOCUMENT_STATUS.MATCHED,
  INBOUND_DOCUMENT_STATUS.CONFIRMED,
];
const HOST_REASONS = ["html_no_pdf_link", "login_required"];

/**
 * "Fetched X of Y" for one organisation: Y is the linked myDATA documents
 * that carry a provider link (not the ones the user covered with their own
 * file), X those whose PDF is attached. The counts come from the database,
 * not from a returned page of rows.
 */
export async function getPdfCoverage(orgId: string): Promise<PdfCoverage> {
  const empty: PdfCoverage = {
    withLink: 0,
    fetched: 0,
    pending: 0,
    failed: 0,
    unavailable: {},
    blocked: {},
    topHosts: [],
  };
  if (!isUuid(orgId)) return empty;

  const hasLink = sql`${inboundDocuments.rawPayloadJson}->>'downloadingInvoiceUrl' is not null`;
  const scope = and(
    eq(inboundDocuments.orgId, orgId),
    inArray(inboundDocuments.status, LINKED),
    inArray(inboundDocuments.source, [
      INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
      INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
    ]),
    hasLink,
  );

  const rows = await db
    .select({
      state: inboundDocuments.pdfState,
      reason: inboundDocuments.pdfReason,
      n: count(),
    })
    .from(inboundDocuments)
    .where(scope)
    .groupBy(inboundDocuments.pdfState, inboundDocuments.pdfReason);

  const out = { ...empty, unavailable: {}, blocked: {} } as PdfCoverage;
  for (const r of rows) {
    if (r.state === STATE.SKIPPED) continue;
    out.withLink += r.n;
    const reason = r.reason ?? "unknown";
    if (r.state === STATE.FETCHED) out.fetched += r.n;
    else if (r.state === STATE.FAILED) out.failed += r.n;
    else if (r.state === STATE.UNAVAILABLE) {
      out.unavailable[reason] = (out.unavailable[reason] ?? 0) + r.n;
    } else if (r.state === STATE.BLOCKED) {
      out.blocked[reason] = (out.blocked[reason] ?? 0) + r.n;
    } else out.pending += r.n;
  }

  out.topHosts = await db
    .select({ host: inboundDocuments.pdfHost, count: count() })
    .from(inboundDocuments)
    .where(and(scope, inArray(inboundDocuments.pdfReason, HOST_REASONS)))
    .groupBy(inboundDocuments.pdfHost)
    .orderBy(desc(count()))
    .limit(10)
    .then((hosts) =>
      hosts.flatMap((h) => (h.host ? [{ host: h.host, count: h.count }] : [])),
    );
  return out;
}
