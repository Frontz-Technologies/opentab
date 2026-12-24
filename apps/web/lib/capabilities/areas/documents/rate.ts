import { and, eq } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import { getFxRate, isCurrencySupported } from "@/lib/fx";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { inOrg } from "@/lib/tenancy";
import { reasonError } from "../../core/errors";

/**
 * The rate of a foreign currency on the issue date, looked up before the
 * transaction opens (never a network call inside one). A rate the caller sent
 * wins; a document in the organisation's own currency needs none; no rate
 * found is a refusal, never 1.
 */
export async function lookUpRate(
  orgId: string,
  want: {
    currency?: string;
    rate?: string;
    date?: string;
    documentId?: string;
  },
): Promise<string | undefined> {
  if (!want.currency || want.rate) return undefined;
  const { base, stored } = await inOrg({ orgId }, async (db) => {
    const [org] = await db
      .select({ base: organisations.defaultCurrency })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const [doc] = want.documentId
      ? await db
          .select({ date: documents.issueDate })
          .from(documents)
          .where(
            and(eq(documents.orgId, orgId), eq(documents.id, want.documentId)),
          )
      : [];
    return { base: org?.base, stored: doc?.date };
  });
  // No lookup for an own currency, or one the provider does not know: lib/books answers.
  if (!base || base === want.currency) return undefined;
  if (!isCurrencySupported(want.currency)) return undefined;
  const date = want.date ?? stored;
  const found =
    date && isCurrencySupported(base)
      ? await getFxRate(
          new Date(`${date}T00:00:00Z`),
          want.currency as SupportedCurrencyCode,
          base as SupportedCurrencyCode,
        )
      : null;
  if (found && (found.kind === "Hit" || found.kind === "StaleFallbackUsed")) {
    return found.value.rate.toFixed(8);
  }
  throw reasonError(
    "invalid_input",
    "Refused: exchange rate required",
    "exchange_rate_required",
  );
}
