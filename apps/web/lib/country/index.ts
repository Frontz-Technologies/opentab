import type { CountryProvider } from "@opentab/country-kit";
import { euProvider } from "./providers/eu";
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
export { sendDestinations, sendingIntegrations } from "./send-destination";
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
  clearAuthError,
  confirmMarkPaid,
  encrypt as encryptMydataKey,
  fillMissingVat,
  mydataLoginState,
  type MydataLoginState,
  isSyncRunning,
  isValidStartDate,
  listBatchInvoices,
  listBulkBatches,
  onMydataCredentialsRemoved,
  onMydataCredentialsSaved,
  prepareReceivedFromRow,
  previewMarkPaid,
  rescanHistory,
  setStartDate,
} from "./providers/gr/integrations/mydata";
export { generateMyDataQR } from "./providers/gr/integrations/mydata/qr";
export {
  isPurchaseRecord,
  purchaseSupplierOf,
} from "./providers/gr/integrations/mydata/inbound/purchase-record";
export { creditParkReason } from "./providers/gr/integrations/mydata/inbound/park-reason";
export { recordPaidOnSpot } from "./providers/gr/integrations/mydata/inbound/document-policy";
export {
  copyWord,
  copyWordOf,
  currentCopies,
  sendOutcome,
  STATUS_WORD,
} from "./send-outcome";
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

/** The VAT rate a new sale line starts with: 0 for a company not registered for VAT. */
export function newLineVatRate(org: {
  countryCode: string;
  vatRegistered: boolean | null;
}): string {
  if (org.vatRegistered === false) return "0";
  return String(getCountryProvider(org.countryCode).getDefaultVatRate());
}

export function getCountryProvider(code: string): CountryProvider {
  return (
    countryRegistry().get(code) ?? euProvider(code) ?? internationalProvider
  );
}
