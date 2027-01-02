/**
 * What the shared demo account cannot do. Everybody who tries the demo uses
 * one account, so it may read, create books records and reset the demo data,
 * and nothing that changes the account itself, reaches outside, or stores a
 * secret. This file is the one list: the capability executor and the auth
 * layer ask it. A new capability or auth endpoint
 * must be put on one of the two lists of its kind, or the table test fails.
 */

/** The reason word a refused result carries; the screen shows the translation. */
export const DEMO_REASON = "demo";

/** The document capabilities by kind (this file reaches the browser); a demo test guards the list. */
const SALE = ["update", "delete", "restore", "issue", "send", "void"];
const DOCUMENT_ACTS: Record<string, string[]> = {
  invoice: [...SALE, "record_payment"],
  credit_note: SALE,
  quote: ["update", "delete", "restore", "send", "accept", "reject", "convert"],
  bill: ["update", "void", "record_payment"],
  supplier_credit: ["update", "void"],
};
const documentCapabilities = [
  ...Object.entries(DOCUMENT_ACTS).flatMap(([kind, acts]) => [
    ...(kind === "supplier_credit" ? [] : [`search_${kind}s`]),
    ...["get", "create", ...acts].map((a) => `${a}_${kind}`),
    ...(acts.includes("issue") ? [`create_issued_${kind}`] : []),
  ]),
  "search_payments",
  "get_payment",
  "void_payment",
];
/** A person's answer about a send, and a new cancel: both reach the tax authority. */
const submissionCapabilities = [
  "resolve_send_invoice",
  "resolve_send_credit_note",
  "cancel_copy_invoice",
];

/** A send emails or files the document. A quote send only marks it sent: nothing leaves the app. */
const leavesTheApp = (name: string) =>
  name.startsWith("send_") && name !== "send_quote";

export const DEMO_LIMITS = {
  capabilities: {
    refused: [
      "update_profile",
      "update_ai_settings",
      "test_ai_connection",
      "check_model_capabilities",
      "save_mailbox",
      "test_mailbox_connection",
      // The tax-authority login is a stored secret.
      "save_integration_credentials",
      "test_integration_connection",
      "save_mydata_credentials",
      "test_mydata_connection",
      // Both reach the tax authority.
      "sync_mydata_now",
      "rescan_mydata",
      // A share link is a way in for somebody outside.
      "create_accountant_share_link",
      "email_accountant_share_link",
      // Visitors share one user: nobody lists or opens earlier chats.
      "list_ai_threads",
      "get_ai_thread",
      // Visitors share one user: one could approve what another's app asked for.
      "list_proposals",
      // A closed period would stop every other visitor's saves.
      "close_fiscal_period",
      "reopen_fiscal_period",
      ...documentCapabilities.filter(leavesTheApp),
      ...submissionCapabilities,
    ],
    allowed: [
      "keep_expense_supplier",
      "add_supplier_contact",
      "find_contact_by_tax_id",
      "claim_file",
      "attach_source_document",
      "apply_source_cancellation",
      "apply_source_correction",
      "book_source_record",
      "confirm_sent_document",
      "link_source_credit",
      "confirm_file",
      "add_document_file",
      "remove_document_file",
      "create_bill_from_inbox",
      "link_inbox_file",
      "name_record_supplier",
      "resolve_inbox_flag",
      "confirm_no_vat",
      "create_bill_from_record",
      "ignore_inbox_item",
      "get_sale_rate",
      "get_sale_form_options",
      "check_bill_match",
      "get_revenue_summary",
      "list_top_clients",
      "list_unpaid_invoices",
      "get_expense_breakdown",
      "list_expense_exceptions",
      "get_vat_position",
      "get_sync_status",
      "search_documents",
      "get_tax_set_aside",
      "get_accountant_checklist",
      "create_contact",
      "update_contact",
      "delete_contact",
      "lookup_contact_vat",
      "search_contacts",
      "get_contact",
      "get_product",
      "search_products",
      "search_expense_categories",
      "create_product",
      "update_product",
      "delete_product",
      "set_expense_category_active",
      "delete_expense_category",
      "update_invoice_numbering",
      "search_fiscal_periods",
      "preview_invoice_numbering",
      "get_user_preferences",
      "update_user_preferences",
      "reset_demo_organisation",
      "update_company_settings",
      "update_organisation_settings",
      "delete_mailbox",
      "read_mailbox_now",
      "reread_mailbox_folder",
      "set_mailbox_enabled",
      "disconnect_connected_app",
      "delete_ai_api_key",
      "delete_ai_thread",
      // By an id nobody can guess, and the card must be dismissable.
      "get_proposal",
      "reject_proposal",
      // The card names the record it is about.
      "get_record_name",
      "delete_integration_credentials",
      "delete_mydata_credentials",
      "get_mydata_credentials_status",
      "set_mydata_start_date",
      "preview_mydata_mark_paid",
      "mark_mydata_imported_paid",
      "import_records",
      "get_mydata_batch_invoices",
      "search_mydata_bulk_batches",
      "retry_document_pdf",
      "start_accountant_package_build",
      "revoke_accountant_share_link",
      "get_accountant_share_activity",
      "resolve_report_period",
      "get_pnl_report",
      "export_pnl_csv",
      "get_vat_report",
      ...documentCapabilities.filter((n) => !leavesTheApp(n)),
      "get_dashboard_data",
      "has_any_data",
    ],
  },
  /** Auth endpoints, by path. The refused ones answer 403 to the demo session. */
  authPaths: {
    refused: [
      "/change-email",
      "/change-password",
      "/delete-user",
      "/delete-user/callback",
      "/link-social",
      "/unlink-account",
      "/list-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
      "/update-session",
      "/update-user",
      "/send-verification-email",
      "/oauth2/authorize",
      "/oauth2/consent",
      "/oauth2/continue",
      "/oauth2/update-consent",
      "/oauth2/delete-consent",
      "/oauth2/create-client",
      "/oauth2/update-client",
      "/oauth2/delete-client",
      "/oauth2/client/rotate-keys",
      "/oauth2/client/rotate-secret",
      "/admin/oauth2/create-client",
      "/admin/oauth2/update-client",
    ],
    /**
     * Left open: sign-in and out, reading the session, and the endpoints that
     * carry no session of the account (tokens, discovery, callbacks). The reset
     * mail is not sent for the demo user (`auth-server.ts`).
     */
    allowed: [
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
      "/account-info",
      "/admin/oauth2/resources",
      "/admin/oauth2/resources/:identifier",
      "/admin/oauth2/resources/:identifier/clients/:client_id",
      "/callback/:id",
      "/error",
      "/get-access-token",
      "/get-session",
      "/jwks",
      "/list-accounts",
      "/oauth2/end-session",
      "/oauth2/end-session/confirm",
      "/oauth2/get-client",
      "/oauth2/get-clients",
      "/oauth2/get-consent",
      "/oauth2/get-consents",
      "/oauth2/introspect",
      "/oauth2/public-client",
      "/oauth2/public-client-prelogin",
      "/oauth2/register",
      "/oauth2/revoke",
      "/oauth2/token",
      "/oauth2/userinfo",
      "/ok",
      "/refresh-token",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/:token",
      "/sign-in/email",
      "/sign-in/social",
      "/sign-out",
      "/sign-up/email",
      "/token",
      "/verify-email",
      "/verify-password",
    ],
  },
} as const;

/** What a refused capability result says; the shape of a `CapabilityErrorDto`. */
export type DemoRefusal = {
  code: "forbidden";
  message: string;
  issues: { path: string; message: string }[];
};

const refusedCapabilities: readonly string[] = DEMO_LIMITS.capabilities.refused;
const refusedPaths: readonly string[] = DEMO_LIMITS.authPaths.refused;

/** The refusal for a capability, or null when the principal may run it. */
export function demoRefusal(
  who: { demo?: boolean },
  name: string,
): DemoRefusal | null {
  if (who.demo !== true || !refusedCapabilities.includes(name)) return null;
  return {
    code: "forbidden",
    message: "Not available in the demo account.",
    issues: [{ path: "reason", message: DEMO_REASON }],
  };
}

/** Whether an auth endpoint is closed to the demo session. */
export function isDemoRefusedAuthPath(path: string): boolean {
  return refusedPaths.includes(path);
}
