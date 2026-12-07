import { db } from "@/lib/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type { getCountryProvider } from "@/lib/country";

/**
 * Collects the footer blocks that country integrations render on an invoice
 * PDF (for example a QR code) from each integration's latest CONFIRMED
 * submission.
 */
export async function collectPdfFooterBlocks(
  invoice: { id: string; invoiceNumber: string | null },
  provider: ReturnType<typeof getCountryProvider>,
): Promise<string[]> {
  const footer: string[] = [];
  for (const integration of provider.integrations) {
    if (!integration.renderOnPdf) continue;
    const [confirmedSub] = await db
      .select()
      .from(countryIntegrationSubmissions)
      .where(
        and(
          eq(countryIntegrationSubmissions.invoiceId, invoice.id),
          eq(countryIntegrationSubmissions.countryCode, provider.code),
          eq(countryIntegrationSubmissions.kind, integration.kind),
          eq(
            countryIntegrationSubmissions.status,
            COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
          ),
        ),
      )
      .orderBy(desc(countryIntegrationSubmissions.createdAt))
      .limit(1);
    if (!confirmedSub) continue;
    // Drafts have no invoice_number. A confirmed mydata submission
    // can only exist for invoices that have already been
    // published/sent (which assigns a number), so this guard is
    // defensive — if it ever trips, skip the footer block rather
    // than crash.
    if (invoice.invoiceNumber === null) continue;
    const block = await integration.renderOnPdf({
      invoice: { invoiceNumber: invoice.invoiceNumber },
      submission: {
        externalId: confirmedSub.externalId,
        qrUrl: confirmedSub.qrUrl,
      },
    });
    if (block) footer.push(block);
  }
  return footer;
}
