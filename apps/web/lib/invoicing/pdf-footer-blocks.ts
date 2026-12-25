import { db as sharedDb } from "@/lib/db";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import { escapeHtml } from "@/components/invoicing/sale-pdf-parts";
import type { getCountryProvider } from "@/lib/country";

const { CONFIRMED, CANCELLED } = COUNTRY_INTEGRATION_SUBMISSION_STATUS;

/** Shown in place of the MARK and QR code of a copy that was cancelled at the authority. */
const CANCELLED_NOTICE = `<p style="margin-top:30px;text-align:right;font-size:12px;color:#b3261e;">Cancelled at the tax authority</p>`;

/**
 * Collects footer blocks (e.g. a QR code) that country integrations render on
 * a PDF from the latest CONFIRMED submission. For a document (`scope`) the
 * submissions are its own, found by `document_id` in its organisation, and a
 * cancelled copy prints a notice instead of a MARK.
 */
export async function collectPdfFooterBlocks(
  invoice: { id: string; invoiceNumber: string | null },
  provider: ReturnType<typeof getCountryProvider>,
  scope?: { db: Db; orgId: string },
): Promise<string[]> {
  const s = countryIntegrationSubmissions;
  const footer: string[] = [];
  for (const integration of provider.integrations) {
    if (!integration.renderOnPdf) continue;
    const [sub] = await (scope?.db ?? sharedDb)
      .select()
      .from(s)
      .where(
        and(
          scope
            ? and(eq(s.orgId, scope.orgId), eq(s.documentId, invoice.id))
            : eq(s.invoiceId, invoice.id),
          eq(s.countryCode, provider.code),
          eq(s.kind, integration.kind),
          scope
            ? inArray(s.status, [CONFIRMED, CANCELLED])
            : eq(s.status, CONFIRMED),
        ),
      )
      .orderBy(desc(s.createdAt))
      .limit(1);
    if (!sub) continue;
    if (sub.status === CANCELLED) {
      footer.push(CANCELLED_NOTICE);
      continue;
    }
    // A CONFIRMED submission implies a published, numbered invoice, so this guard
    // is defensive: skip the footer block rather than crash.
    if (invoice.invoiceNumber === null) continue;
    const block = await integration.renderOnPdf({
      invoice: { invoiceNumber: invoice.invoiceNumber },
      submission: scope
        ? {
            externalId: sub.externalId && escapeHtml(sub.externalId),
            qrUrl:
              sub.qrUrl && /^https?:\/\//i.test(sub.qrUrl) ? sub.qrUrl : null,
          }
        : { externalId: sub.externalId, qrUrl: sub.qrUrl },
    });
    if (block) footer.push(block);
  }
  return footer;
}
