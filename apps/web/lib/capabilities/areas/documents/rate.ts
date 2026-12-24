import { and, eq } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import { getFxRate, isCurrencySupported } from "@/lib/fx";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { inOrg } from "@/lib/tenancy";
import { reasonError } from "../../core/errors";

export type LookedUp = {
  rate: string;
  /** The stored currency and date the lookup started from; lib/books checks them again under the lock. */
  seen?: { currencyCode: string; issueDate: string };
};

/**
 * The rate of a foreign currency on the issue date, looked up before the
 * transaction opens (never a network call inside one). A rate the caller sent
 * is never replaced; an update looks up only when the currency or the date
 * really changes. The organisation's own currency needs none; no rate found
 * is a refusal, never 1.
 */
export async function lookUpRate(
  orgId: string,
  want: {
    currency?: string;
    rate?: string;
    date?: string;
    documentId?: string;
  },
): Promise<LookedUp | undefined> {
  if (want.rate) return undefined;
  const { base, stored } = await inOrg({ orgId }, async (db) => {
    const [org] = await db
      .select({ base: organisations.defaultCurrency })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const [doc] = want.documentId
      ? await db
          .select({
            currencyCode: documents.currencyCode,
            issueDate: documents.issueDate,
          })
          .from(documents)
          .where(
            and(eq(documents.orgId, orgId), eq(documents.id, want.documentId)),
          )
      : [];
    return { base: org?.base, stored: doc };
  });
  const currency = want.currency ?? stored?.currencyCode;
  const date = want.date ?? stored?.issueDate;
  if (!currency || !date || !base || base === currency) return undefined;
  if (stored?.currencyCode === currency && stored.issueDate === date) {
    return undefined;
  }
  // One the provider does not know: lib/books answers.
  if (!isCurrencySupported(currency) || !isCurrencySupported(base)) {
    return undefined;
  }
  const found = await getFxRate(
    new Date(`${date}T00:00:00Z`),
    currency as SupportedCurrencyCode,
    base as SupportedCurrencyCode,
  );
  if (found.kind === "Hit" || found.kind === "StaleFallbackUsed") {
    return { rate: found.value.rate.toFixed(8), seen: stored };
  }
  throw reasonError(
    "invalid_input",
    "Refused: exchange rate required",
    "exchange_rate_required",
  );
}
