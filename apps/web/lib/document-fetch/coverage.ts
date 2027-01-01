import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  inboxItems,
  INBOX_ITEM_PDF_STATE as STATE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { isUuid } from "@/lib/inbox";
import { inOrg, PDF_SOURCES } from "@/lib/tenancy";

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

const HOST_REASONS = ["html_no_pdf_link", "login_required"];

function stateCounts(db: Db, scope: SQL) {
  return db
    .select({
      state: inboxItems.pdfState,
      reason: inboxItems.pdfReason,
      n: count(),
    })
    .from(inboxItems)
    .where(scope)
    .groupBy(inboxItems.pdfState, inboxItems.pdfReason);
}

function hostCounts(db: Db, scope: SQL) {
  return db
    .select({ host: inboxItems.pdfHost, count: count() })
    .from(inboxItems)
    .where(and(scope, inArray(inboxItems.pdfReason, HOST_REASONS)))
    .groupBy(inboxItems.pdfHost)
    .orderBy(desc(count()))
    .limit(10);
}

/**
 * "Fetched X of Y" for one org. Y = linked myDATA documents with a provider link, not user-covered ones; X =
 * those with a PDF attached. Counts come from the database, not a page.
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

  const hasLink = sql`${inboxItems.rawPayloadJson}->>'downloadingInvoiceUrl' is not null`;
  const scope = and(
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
    inArray(inboxItems.source, PDF_SOURCES),
    hasLink,
  ) as SQL;
  const { rows, topHosts } = await inOrg({ orgId }, async (db) => ({
    rows: await stateCounts(db, scope),
    topHosts: await hostCounts(db, scope),
  }));

  const out = { ...empty, unavailable: {}, blocked: {} } as PdfCoverage;
  for (const r of rows) {
    if (r.state === STATE.SKIPPED || r.state === STATE.NO_LINK) continue;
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

  out.topHosts = topHosts.flatMap((h) =>
    h.host ? [{ host: h.host, count: h.count }] : [],
  );
  return out;
}
