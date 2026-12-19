import { db } from "@/lib/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type { getCountryProvider } from "@/lib/country";

/**
 * Collects footer blocks (e.g. a QR code) that country integrations render on
 * an invoice PDF from the latest CONFIRMED submission.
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
    // A CONFIRMED submission implies a published, numbered invoice, so this guard
    // is defensive: skip the footer block rather than crash.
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
