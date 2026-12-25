import type { CountryProvider } from "@opentab/country-kit";
import { internationalProvider } from "./providers/international";
import { COUNTRIES } from "./countries";
import { createCountryRegistry, type CountryRegistry } from "./registry";

export type {
  CountryProvider,
  VatRate,
  TaxOffice,
  CompanyLookupResult,
  TaxCodeMapping,
} from "@opentab/country-kit";

export { enabledIntegrations, syncIntegration } from "./enablement";
export {
  encryptField,
  decryptField,
  encryptConfig,
  decryptConfig,
} from "./crypto";
export {
  testConnectionWaitSeconds,
  throttleTestConnection,
} from "./test-connection-throttle";
export {
  MydataIntegration,
  encrypt as encryptMydataKey,
  fillMissingVat,
  isValidStartDate,
  onMydataCredentialsRemoved,
  onMydataCredentialsSaved,
  prepareReceivedFromRow,
  setStartDate,
} from "./providers/gr/integrations/mydata";
export { generateMyDataQR } from "./providers/gr/integrations/mydata/qr";
export {
  isPurchaseRecord,
  purchaseSupplierOf,
} from "./providers/gr/integrations/mydata/inbound/purchase-record";
export { creditParkReason } from "./providers/gr/integrations/mydata/inbound/park-reason";
export { currentCopies, sendOutcome } from "./send-outcome";
export {
  applyResolution,
  lockVoidInvoice,
  prepareResolution,
  SubmissionRefusedError,
  type Prepared as ResolutionPrepared,
  type Resolution,
} from "./resolve-submission";

// Built on first use: a provider module can import this index while
// countries.ts is still loading, so no provider is read at import time.
let registry: CountryRegistry | undefined;

function countryRegistry(): CountryRegistry {
  registry ??= createCountryRegistry(COUNTRIES.map((load) => load()));
  return registry;
}

export function getCountryProvider(code: string | null): CountryProvider {
  if (!code) return internationalProvider;
  return countryRegistry().get(code) ?? internationalProvider;
}
export { cancelDocument } from "./cancel-document";
export { submitDocument } from "./submit-document";
export type { SubmitInvoiceResult } from "./submit-invoice";
export { AfterAttemptError } from "./submit-outcome";
