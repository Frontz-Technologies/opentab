import type { CountryProvider } from "@opentab/country-kit";
import { isDirectSubmissionEnabled } from "@/lib/config";

/** The integrations of a country that take a document of this kind: an invoice, or else a credit note. */
export function sendingIntegrations(
  provider: Pick<CountryProvider, "integrations">,
  kind: string,
) {
  return provider.integrations.filter((integration) =>
    kind === "invoice" ? integration.submit : integration.submitCreditNote,
  );
}

/**
 * Where the worker sends a document of this kind: the codes of the integrations
 * it picks, in its order, empty when none or when direct submission is off.
 */
export function sendDestinations(
  provider: Pick<CountryProvider, "integrations">,
  kind: string,
): string[] {
  if (!isDirectSubmissionEnabled()) return [];
  return sendingIntegrations(provider, kind).map((i) => i.kind);
}
