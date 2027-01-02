import { defineRegistry } from "./core/registry";
import { accountantPackageArea } from "./areas/accountant-package";
import { accountArea } from "./areas/account";
import { dashboardArea } from "./areas/dashboard";
import { reportArea } from "./areas/report";
import { contactArea } from "./areas/contact";
import {
  attachSourceDocument,
  applySourceCancellation,
  applySourceCorrection,
  bookSourceRecord,
  sourceRecordEntity,
} from "./areas/source-record";
import { confirmSentDocument, linkSourceCredit } from "./areas/source-links";
import { checkBillMatch } from "./areas/bill-match";
import { keepExpenseSupplier } from "./areas/keep-supplier";
import {
  addSupplierContact,
  findContactByTaxId,
} from "./areas/supplier-contact";
import {
  addDocumentFile,
  claimFileUpload,
  confirmFileUpload,
  fileEntity,
  removeFileOfDocument,
} from "./areas/document-files";
import {
  createBillFromInbox,
  linkInboxFile,
  nameRecordSupplier,
} from "./areas/inbox-bill";
import {
  confirmNoVat,
  createBillFromInboxRecord,
  ignoreInboxItem,
  resolveInboxFlag,
} from "./areas/inbox";
import {
  exchangeRateEntity,
  getSaleFormOptions,
  getSaleRate,
  saleFormEntity,
} from "./areas/sale-form";
import { expenseCategoryArea } from "./areas/expense-category";
import {
  importEntity,
  importRecords,
  previewImportContacts,
} from "./areas/import";
import { aiSettingsArea } from "./areas/ai-settings";
import { aiThreadArea } from "./areas/ai-thread";
import { connectedAppArea } from "./areas/connected-app";
import { fiscalPeriodArea } from "./areas/fiscal-period";
import { invoiceNumberingArea } from "./areas/invoice-numbering";
import { mailboxArea } from "./areas/mailbox";
import { documentPdfArea } from "./areas/document-pdf";
import { mydataSyncArea } from "./areas/mydata-sync";
import { organisationArea } from "./areas/organisation";
import { productArea } from "./areas/product";
import { proposalArea } from "./areas/proposal";
import { recordNameArea } from "./areas/record-name";
import { taxCredentialsArea } from "./areas/tax-credentials";
import { userPreferencesArea } from "./areas/user-preferences";
import { insightCapabilities, insightEntity } from "./areas/insights";
import { documentArea } from "./areas/documents/factory";
import { DOCUMENT_SURFACES } from "./areas/documents/surfaces";
import { submissionCapabilities } from "./areas/documents/submissions";
import { convertCapabilities } from "./areas/documents/convert";
import type {
  DocumentCapabilityName,
  DocumentCapabilityOutput,
} from "./areas/documents/names";

/** Every entity and capability. Add each area here, one line per area. */
const capabilities = [
  ...insightCapabilities,
  ...contactArea.capabilities,
  keepExpenseSupplier,
  addSupplierContact,
  findContactByTaxId,
  claimFileUpload,
  confirmFileUpload,
  addDocumentFile,
  removeFileOfDocument,
  createBillFromInbox,
  linkInboxFile,
  nameRecordSupplier,
  resolveInboxFlag,
  confirmNoVat,
  createBillFromInboxRecord,
  ignoreInboxItem,
  attachSourceDocument,
  applySourceCancellation,
  applySourceCorrection,
  bookSourceRecord,
  confirmSentDocument,
  linkSourceCredit,
  checkBillMatch,
  getSaleRate,
  getSaleFormOptions,
  importRecords,
  previewImportContacts,
  ...productArea.capabilities,
  ...expenseCategoryArea.capabilities,
  ...invoiceNumberingArea.capabilities,
  ...fiscalPeriodArea.capabilities,
  ...userPreferencesArea.capabilities,
  ...accountArea.capabilities,
  ...organisationArea.capabilities,
  ...mailboxArea.capabilities,
  ...connectedAppArea.capabilities,
  ...aiSettingsArea.capabilities,
  ...aiThreadArea.capabilities,
  ...proposalArea.capabilities,
  ...accountantPackageArea.capabilities,
  ...reportArea.capabilities,
  ...dashboardArea.capabilities,
  ...taxCredentialsArea.capabilities,
  ...recordNameArea.capabilities,
  ...mydataSyncArea.capabilities,
  ...documentPdfArea.capabilities,
] as const;

export const registry = defineRegistry(
  [
    insightEntity,
    exchangeRateEntity,
    saleFormEntity,
    importEntity,
    fileEntity,
    sourceRecordEntity,
    ...contactArea.entities,
    ...productArea.entities,
    ...expenseCategoryArea.entities,
    ...invoiceNumberingArea.entities,
    ...fiscalPeriodArea.entities,
    ...userPreferencesArea.entities,
    ...accountArea.entities,
    ...organisationArea.entities,
    ...mailboxArea.entities,
    ...connectedAppArea.entities,
    ...aiSettingsArea.entities,
    ...aiThreadArea.entities,
    ...proposalArea.entities,
    ...accountantPackageArea.entities,
    ...reportArea.entities,
    ...dashboardArea.entities,
    ...taxCredentialsArea.entities,
    ...documentArea.entities,
    ...mydataSyncArea.entities,
    ...documentPdfArea.entities,
  ],
  [
    ...capabilities,
    ...documentArea.capabilities,
    // Where invoices are offered, on the web only.
    ...submissionCapabilities(DOCUMENT_SURFACES.invoice),
    ...convertCapabilities(DOCUMENT_SURFACES.quote),
  ],
);

/**
 * The registry without its writes. The chat's shared tools run on it until
 * its writes go through proposals, so no write call is offered or run there.
 */
export const readRegistry = defineRegistry(
  registry.entities,
  registry.capabilities.filter((c) => c.effect === "read"),
);

type Registered = (typeof capabilities)[number];

/** The name of every registered capability. */
export type CapabilityName = Registered["name"] | DocumentCapabilityName;

/** What a registered capability returns on success. */
export type CapabilityOutput<N extends CapabilityName> =
  N extends DocumentCapabilityName
    ? DocumentCapabilityOutput<N>
    : Exclude<Extract<Registered, { name: N }>["outputType"], undefined>;

export function getCapability(name: string) {
  return registry.get(name);
}
