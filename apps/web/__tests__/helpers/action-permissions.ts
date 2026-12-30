import { registry, type CapabilityName } from "@/lib/capabilities";
import type { Permission } from "@/lib/permissions";

/**
 * Every export of every "use server" file. A moved action names its
 * registered capability and nothing else: the registry holds the permission
 * and the kind. `write` entries are called by the walker with each refused role.
 */
export type ActionEntry =
  | { capability: CapabilityName }
  | {
      permission: Permission | "public";
      kind: "read" | "write";
      demo: DemoEntry;
    };

/**
 * What the shared demo account may do with an action that is not a capability:
 * `allowed`, or `refused` under its name on `DEMO_LIMITS.actions.refused`. A
 * moved action takes this from `DEMO_LIMITS.capabilities`. A new action or
 * route must say which, or this file does not compile.
 */
export type DemoEntry = "allowed" | { refused: string };

/** The permission and kind of an entry, from the registry for a moved action. */
export function resolveEntry(entry: ActionEntry): {
  permission: Permission | "public";
  kind: "read" | "write";
} {
  if (!("capability" in entry)) {
    return { permission: entry.permission, kind: entry.kind };
  }
  const def = registry.get(entry.capability);
  if (!def) throw new Error(`unknown capability ${entry.capability}`);
  return { permission: def.permission, kind: def.effect };
}

export const ACTIONS: Record<string, ActionEntry> = {
  "app/(app)/proposals/actions.ts#getProposalCard": {
    permission: "self.manage",
    kind: "read",
    demo: "allowed",
  },
  "app/(app)/proposals/actions.ts#approveProposal": {
    permission: "self.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/proposals/actions.ts#editProposalFields": {
    permission: "self.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/proposals/actions.ts#rejectProposalCard": {
    permission: "self.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/accountant/actions.ts#startBuild": {
    capability: "start_accountant_package_build",
  },
  "app/(app)/accountant/share-actions.ts#createShareLink": {
    capability: "create_accountant_share_link",
  },
  "app/(app)/accountant/share-actions.ts#revokeShareLink": {
    capability: "revoke_accountant_share_link",
  },
  "app/(app)/accountant/share-actions.ts#emailShareLink": {
    capability: "email_accountant_share_link",
  },
  "app/(app)/accountant/share-actions.ts#getShareActivity": {
    capability: "get_accountant_share_activity",
  },
  "app/(app)/contacts/actions.ts#createContact": {
    capability: "create_contact",
  },
  "app/(app)/contacts/actions.ts#updateContact": {
    capability: "update_contact",
  },
  "app/(app)/contacts/actions.ts#deleteContact": {
    capability: "delete_contact",
  },
  "app/(app)/contacts/actions.ts#lookupVat": {
    capability: "lookup_contact_vat",
  },
  "app/(app)/contacts/actions.ts#getContactForCard": {
    capability: "get_contact",
  },
  "app/(app)/credit-notes/actions.ts#createCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/credit-notes/actions.ts#updateCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/credit-notes/actions.ts#publishCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/credit-notes/actions.ts#sendCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/credit-notes/actions.ts#cancelCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/credit-notes/actions.ts#deleteCreditNote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/dashboard/actions.ts#getDashboardData": {
    capability: "get_dashboard_data",
  },
  "app/(app)/dashboard/actions.ts#hasAnyData": {
    capability: "has_any_data",
  },
  "app/(app)/documents/actions.ts#applySourceValues": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#keepMine": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#confirmDuplicate": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#notDuplicate": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#sameDocument": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#markDifferent": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#markFlagDone": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#markNoVat": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#createExpenseFromRecord": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/documents/actions.ts#ignoreRecord": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/[id]/pdf-fetch-actions.ts#retryPdfFetchAction": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#lookupVat": {
    permission: "books.read",
    kind: "read",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#findContactByVat": {
    permission: "books.read",
    kind: "read",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#createSupplierContact": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#createExpense": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#addReceiptToExpense": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#uploadAndExtractReceipt": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#checkReceiptMatch": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#cleanupTempAttachment": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#updateExpense": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/actions.ts#deleteExpense": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/categories/actions.ts#deleteCategory": {
    capability: "delete_expense_category",
  },
  "app/(app)/expenses/categories/actions.ts#setCategoryActive": {
    capability: "set_expense_category_active",
  },
  "app/(app)/expenses/edit-actions.ts#addExpenseFile": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/edit-actions.ts#setExpenseCategory": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/expenses/edit-actions.ts#removeExpenseFile": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/import/[entity]/actions.ts#uploadImportCsv": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/import/[entity]/actions.ts#commitImport": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/import/[entity]/actions.ts#cleanupImport": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/import/[entity]/actions.ts#getSampleCsv": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/import/[entity]/actions.ts#getAiSuggestions": {
    permission: "settings.manage",
    kind: "read",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#createInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#updateInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#sendInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#publishInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#markAsPaid": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#cancelInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/actions.ts#deleteInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/integration-actions.ts#retryIntegrationSubmission": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/integration-actions.ts#cancelIntegrationSubmission": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-form-actions.ts#createSaleDraft": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-form-actions.ts#createAndPublishSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-form-actions.ts#createQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-form-actions.ts#createCreditDraft": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-form-actions.ts#createAndPublishCredit": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#issueSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#sendSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#cancelSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#deleteSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#restoreSale": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#sendQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#acceptQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#rejectQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#deleteQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#restoreQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#convertQuoteToInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#recordSalePayment": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#voidSalePayment": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#saleRate": {
    permission: "books.write",
    kind: "read",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#resolveSend": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/invoices/sale-actions.ts#cancelCopyAgain": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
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
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#updateQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#sendQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#acceptQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#rejectQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#convertToInvoice": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/quotes/actions.ts#deleteQuote": {
    permission: "books.write",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/reports/actions.ts#resolveReportPeriod": {
    capability: "resolve_report_period",
  },
  "app/(app)/reports/actions.ts#getPnlReport": {
    capability: "get_pnl_report",
  },
  "app/(app)/reports/actions.ts#exportPnlCsv": {
    capability: "export_pnl_csv",
  },
  "app/(app)/reports/actions.ts#getVatReport": {
    capability: "get_vat_report",
  },
  "app/(app)/settings/account/actions.ts#updateProfile": {
    capability: "update_profile",
  },
  "app/(app)/settings/account/actions.ts#resetDemoAction": {
    capability: "reset_demo_organisation",
  },
  "app/(app)/settings/appearance/actions.ts#updateAppearanceSettings": {
    capability: "update_user_preferences",
  },
  "app/(app)/settings/general/actions.ts#updateGeneralSettings": {
    capability: "update_user_preferences",
  },
  "app/(app)/settings/integrations/[slug]/actions.ts#saveIntegrationCredentials":
    { capability: "save_integration_credentials" },
  "app/(app)/settings/integrations/[slug]/actions.ts#testIntegrationConnection":
    { capability: "test_integration_connection" },
  "app/(app)/settings/integrations/[slug]/actions.ts#deleteIntegrationCredentials":
    { capability: "delete_integration_credentials" },
  "app/(app)/settings/integrations/connected-apps/actions.ts#disconnectApp": {
    capability: "disconnect_connected_app",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#saveMailbox": {
    capability: "save_mailbox",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#testMailbox": {
    capability: "test_mailbox_connection",
  },
  "app/(app)/settings/integrations/mailbox/actions.ts#disconnectMailbox": {
    capability: "delete_mailbox",
  },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#readMailboxNow": {
    capability: "read_mailbox_now",
  },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#rereadMailboxFolder":
    {
      capability: "reread_mailbox_folder",
    },
  "app/(app)/settings/integrations/mailbox/control-actions.ts#setMailboxEnabled":
    {
      capability: "set_mailbox_enabled",
    },
  "app/(app)/settings/integrations/mailbox/import-actions.ts#importNotInvoiceFile":
    {
      permission: "settings.manage",
      kind: "write",
      demo: "allowed",
    },
  "app/(app)/settings/integrations/mydata/actions.ts#saveMyDataCredentials": {
    capability: "save_mydata_credentials",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#testMyDataConnection": {
    capability: "test_mydata_connection",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#deleteMyDataCredentials": {
    capability: "delete_mydata_credentials",
  },
  "app/(app)/settings/integrations/mydata/actions.ts#getMyDataCredentialsStatus":
    { capability: "get_mydata_credentials_status" },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#syncNow": {
    permission: "settings.manage",
    kind: "write",
    demo: { refused: "sync_mydata_now" },
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#rescan": {
    permission: "settings.manage",
    kind: "write",
    demo: { refused: "rescan_mydata" },
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#saveStartDate": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#previewMarkImportedPaid":
    { permission: "settings.manage", kind: "write", demo: "allowed" },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#confirmMarkImportedPaid":
    { permission: "settings.manage", kind: "write", demo: "allowed" },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#getBatchInvoices": {
    permission: "settings.manage",
    kind: "write",
    demo: "allowed",
  },
  "app/(app)/settings/integrations/mydata/sync-actions.ts#getRecentBulkBatches":
    { permission: "settings.manage", kind: "write", demo: "allowed" },
  "app/(app)/settings/numbering/actions.ts#updateInvoiceNumbering": {
    capability: "update_invoice_numbering",
  },
  "app/(app)/settings/organisation/actions.ts#updateCompanySettings": {
    capability: "update_organisation_settings",
  },
  "app/(auth)/login/actions.ts#getDemoCredentialsAction": {
    permission: "public",
    kind: "read",
    demo: "allowed",
  },
  "lib/actions/ai-settings.ts#updateAiSettings": {
    capability: "update_ai_settings",
  },
  "lib/actions/ai-settings.ts#deleteApiKey": {
    capability: "delete_ai_api_key",
  },
  "lib/actions/ai-settings.ts#testAiConnection": {
    capability: "test_ai_connection",
  },
  "lib/actions/ai-settings.ts#checkModelCapabilities": {
    capability: "check_model_capabilities",
  },
  "lib/actions/ai-threads.ts#listAiThreads": { capability: "list_ai_threads" },
  "lib/actions/ai-threads.ts#loadAiThread": { capability: "get_ai_thread" },
  "lib/actions/ai-threads.ts#deleteAiThread": {
    capability: "delete_ai_thread",
  },
  "lib/actions/user-preferences.ts#getUserPreferences": {
    capability: "get_user_preferences",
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

/**
 * Every route handler, and what the shared demo account may do with it. The
 * auth routes are closed or open by `DEMO_LIMITS.authPaths`; the chat route
 * uses the operator's AI key only under a budget (`ai-usage`).
 */
export const API_ROUTES: Record<string, DemoEntry> = {
  "app/.well-known/oauth-authorization-server/api/auth/route.ts": "allowed",
  "app/.well-known/oauth-protected-resource/[[...path]]/route.ts": "allowed",
  "app/api/accountant/packages/[id]/download/route.ts": "allowed",
  "app/api/ai/chat/route.ts": "allowed",
  "app/api/auth/[...all]/route.ts": "allowed",
  "app/api/credit-notes/[id]/activity.csv/route.ts": "allowed",
  "app/api/credit-notes/[id]/pdf/route.ts": "allowed",
  "app/api/files/[...path]/route.ts": "allowed",
  "app/api/fx/preview/route.ts": "allowed",
  "app/api/healthz/route.ts": "allowed",
  "app/api/import/cleanup/route.ts": "allowed",
  "app/api/invoices/[id]/activity.csv/route.ts": "allowed",
  "app/api/invoices/[id]/pdf/route.ts": "allowed",
  "app/api/mcp/route.ts": "allowed",
  "app/share/package/[token]/download/route.ts": "allowed",
  "app/share/package/[token]/unlock/route.ts": "allowed",
};
