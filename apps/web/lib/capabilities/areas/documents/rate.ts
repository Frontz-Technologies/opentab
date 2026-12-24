import { and, eq } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import { getFxRate, isCurrencySupported } from "@/lib/fx";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { inOrg } from "@/lib/tenancy";
import { reasonError } from "../../core/errors";

export type LookedUp = {
  rate?: string;
  seen?: { currencyCode: string; issueDate: string };
};

const readStored = (orgId: string, documentId?: string) =>
  inOrg({ orgId }, async (db) => {
    const [org] = await db
      .select({ base: organisations.defaultCurrency })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const [doc] = documentId
      ? await db
          .select({
            currencyCode: documents.currencyCode,
            issueDate: documents.issueDate,
          })
          .from(documents)
          .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)))
      : [];
    return { base: org?.base, stored: doc };
  });

/**
 * The rate of a foreign currency on the issue date, looked up before the
 * transaction opens. A rate the caller sent is never replaced; an update looks
 * up only when currency or date really change; none found is a refusal, never
 * 1. An update that sends currency or date always says what it saw (`seen`),
 * also when nothing was looked up: the lock checks it again.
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
  if (want.rate || (want.documentId && !want.currency && !want.date)) {
    return undefined;
  }
  const { base, stored } = await readStored(orgId, want.documentId);
  const currency = want.currency ?? stored?.currencyCode;
  const date = want.date ?? stored?.issueDate;
  const unchanged = stored && { seen: stored };
  const same = stored?.currencyCode === currency && stored?.issueDate === date;
  const known = !!currency && isCurrencySupported(currency);
  if (!date || !base || base === currency || same || !known) return unchanged;
  if (!isCurrencySupported(base)) return unchanged;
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
