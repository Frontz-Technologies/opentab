import { getCountryProvider } from "./provider";

export type {
  CountryProvider,
  VatRate,
  TaxOffice,
  CompanyLookupResult,
} from "@opentab/country-kit";

export { getCountryProvider };
export { cancelDocument } from "./cancel-document";
export { enabledIntegrations, syncIntegration } from "./enablement";
export { introspectZodSchema } from "./schema-introspect";
export type { IntrospectedField } from "./schema-introspect";
export { submitDocument } from "./submit-document";
export { AfterAttemptError } from "./submit-outcome";
export type { SubmitInvoiceResult } from "./submit-outcome";
export { sendDestinations } from "./send-destination";
export {
  MydataIntegration,
  clearAuthError,
  confirmMarkPaid,
  encrypt as encryptMydataKey,
  fillMissingVat,
  getSyncStatus,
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
export {
  answerSentCopy,
  creditedReferences,
  flagSentCancelled,
  sourceSettleOptions,
} from "./source-records";
export { generateMyDataQR } from "./providers/gr/integrations/mydata/qr";
export {
  copyWordOf,
  currentCopies,
  sendOutcome,
  STATUS_WORD,
} from "./send-outcome";
export {
  applyResolution,
  lockVoidInvoice,
  prepareResolution,
} from "./resolve-submission";
export { SubmissionRefusedError } from "./mark";

/** The VAT rate a new sale line starts with: 0 for a company not registered for VAT. */
export function newLineVatRate(org: {
  countryCode: string;
  vatRegistered: boolean | null;
}): string {
  if (org.vatRegistered === false) return "0";
  return String(getCountryProvider(org.countryCode).getDefaultVatRate());
}
