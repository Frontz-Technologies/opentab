import { registry, type CapabilityName } from "@/lib/capabilities";
import type { Permission } from "@/lib/permissions";

/**
 * Every export of every "use server" file. A moved action names its
 * registered capability and nothing else: the registry holds the permission
 * and the kind. `write` entries are called by the walker with each refused role.
 */
export type ActionEntry =
  | { capability: CapabilityName }
  | { permission: Permission | "public"; kind: "read" | "write" };

/** The permission and kind of an entry, from the registry for a moved action. */
export function resolveEntry(entry: ActionEntry): {
  permission: Permission | "public";
  kind: "read" | "write";
} {
  if (!("capability" in entry)) return entry;
  const def = registry.get(entry.capability);
  if (!def) throw new Error(`unknown capability ${entry.capability}`);
  return { permission: def.permission, kind: def.effect };
}

export const ACTIONS: Record<string, ActionEntry> = {
  "app/(app)/accountant/actions.ts#startBuild": {
    permission: "books.export",
    kind: "write",
  },
  "app/(app)/accountant/share-actions.ts#createShareLink": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/accountant/share-actions.ts#revokeShareLink": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/accountant/share-actions.ts#emailShareLink": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/accountant/share-actions.ts#getShareActivity": {
    permission: "settings.manage",
    kind: "read",
  },
  "app/(app)/contacts/actions.ts#createContact": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/contacts/actions.ts#updateContact": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/contacts/actions.ts#deleteContact": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/contacts/actions.ts#lookupVat": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/credit-notes/actions.ts#createCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/credit-notes/actions.ts#updateCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/credit-notes/actions.ts#publishCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/credit-notes/actions.ts#sendCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/credit-notes/actions.ts#cancelCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/credit-notes/actions.ts#deleteCreditNote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/dashboard/actions.ts#getDashboardData": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/dashboard/actions.ts#hasAnyData": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/documents/actions.ts#applySourceValues": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#keepMine": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#confirmDuplicate": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#notDuplicate": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#sameDocument": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#markDifferent": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#markFlagDone": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#markNoVat": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#createExpenseFromRecord": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/documents/actions.ts#ignoreRecord": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/[id]/pdf-fetch-actions.ts#retryPdfFetchAction": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#lookupVat": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/expenses/actions.ts#findContactByVat": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/expenses/actions.ts#createSupplierContact": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#createExpense": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#addReceiptToExpense": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#uploadAndExtractReceipt": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#checkReceiptMatch": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#cleanupTempAttachment": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#updateExpense": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/actions.ts#deleteExpense": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/categories/actions.ts#deleteCategory": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/categories/actions.ts#toggleCategory": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/edit-actions.ts#addExpenseFile": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/edit-actions.ts#setExpenseCategory": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/expenses/edit-actions.ts#removeExpenseFile": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/import/[entity]/actions.ts#uploadImportCsv": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/import/[entity]/actions.ts#commitImport": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/import/[entity]/actions.ts#cleanupImport": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/import/[entity]/actions.ts#getSampleCsv": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/import/[entity]/actions.ts#getAiSuggestions": {
    permission: "settings.manage",
    kind: "read",
  },
  "app/(app)/invoices/actions.ts#createInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#updateInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#sendInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#publishInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#markAsPaid": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#cancelInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/actions.ts#deleteInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/integration-actions.ts#retryIntegrationSubmission": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/invoices/integration-actions.ts#cancelIntegrationSubmission": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/products/actions.ts#createProduct": {
    capability: "create_product",
  },
  "app/(app)/products/actions.ts#updateProduct": {
    capability: "update_product",
  },
  "app/(app)/products/actions.ts#deleteProduct": {
    capability: "delete_product",
  },
  "app/(app)/quotes/actions.ts#createQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#updateQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#sendQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#acceptQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#rejectQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#convertToInvoice": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/quotes/actions.ts#deleteQuote": {
    permission: "books.write",
    kind: "write",
  },
  "app/(app)/reports/actions.ts#resolveReportPeriod": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/reports/actions.ts#getPnlReport": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/reports/actions.ts#exportPnlCsv": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/reports/actions.ts#getVatReport": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/settings/account/actions.ts#updateProfile": {
    permission: "self.manage",
    kind: "write",
  },
  "app/(app)/settings/account/actions.ts#resetDemoAction": {
    permission: "account.manage",
    kind: "write",
  },
  "app/(app)/settings/appearance/actions.ts#updateAppearanceSettings": {
    permission: "self.manage",
    kind: "write",
  },
  "app/(app)/settings/general/actions.ts#updateGeneralSettings": {
    permission: "self.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/[slug]/actions.ts#saveIntegrationCredentials":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/[slug]/actions.ts#testIntegrationConnection":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/[slug]/actions.ts#deleteIntegrationCredentials":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/connected-apps/actions.ts#disconnectApp": {
    permission: "self.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#saveMailbox": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#testMailbox": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#disconnectMailbox": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#readMailboxNow": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#rereadMailboxFolder":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#setMailboxEnabled":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#importNotInvoiceFile":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/mydata/actions.ts#saveMyDataCredentials": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#testMyDataConnection": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#deleteMyDataCredentials": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#getMyDataCredentialsStatus":
    { permission: "books.read", kind: "read" },
  "app/(app)/settings/integrations/mydata/actions.ts#getMyDataSyncStatus": {
    permission: "books.read",
    kind: "read",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#syncNow": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#rescan": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#saveStartDate": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#previewMarkImportedPaid":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#confirmMarkImportedPaid":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#getBatchInvoices": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#getRecentBulkBatches":
    { permission: "settings.manage", kind: "write" },
  "app/(app)/settings/numbering/actions.ts#updateInvoiceNumbering": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/organisation/actions.ts#updateCompanySettings": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(app)/settings/organisation/actions.ts#updateOrgTaxSettings": {
    permission: "settings.manage",
    kind: "write",
  },
  "app/(auth)/login/actions.ts#getDemoCredentialsAction": {
    permission: "public",
    kind: "read",
  },
  "lib/actions/ai-settings.ts#updateAiSettings": {
    permission: "settings.manage",
    kind: "write",
  },
  "lib/actions/ai-settings.ts#deleteApiKey": {
    permission: "settings.manage",
    kind: "write",
  },
  "lib/actions/ai-settings.ts#testAiConnection": {
    permission: "settings.manage",
    kind: "write",
  },
  "lib/actions/ai-settings.ts#checkModelCapabilities": {
    permission: "settings.manage",
    kind: "write",
  },
  "lib/actions/ai-threads.ts#listAiThreads": {
    permission: "self.manage",
    kind: "read",
  },
  "lib/actions/ai-threads.ts#loadAiThread": {
    permission: "self.manage",
    kind: "read",
  },
  "lib/actions/ai-threads.ts#deleteAiThread": {
    permission: "self.manage",
    kind: "write",
  },
  "lib/actions/user-preferences.ts#getUserPreferences": {
    permission: "self.manage",
    kind: "read",
  },
  "lib/actions/user-preferences.ts#upsertUserPreferences": {
    permission: "self.manage",
    kind: "write",
  },
};

/** Route handlers that write, with the permission they need. */
export const WRITE_ROUTES: {
  file: string;
  method: "POST";
  permission: Permission;
}[] = [
  {
    file: "app/api/import/cleanup/route.ts",
    method: "POST",
    permission: "settings.manage",
  },
];
