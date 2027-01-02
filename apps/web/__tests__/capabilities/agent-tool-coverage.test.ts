import { describe, expect, it } from "vitest";
import { asSchema } from "ai";
import { createGenericTools, readRegistry, registry } from "@/lib/capabilities";
import { KINDS } from "@/lib/books";
import {
  callOf,
  catalogueLine,
  inputSchema,
  toolOf,
} from "@/lib/capabilities/tools/catalogue";
import { offered } from "@/lib/capabilities/tools/offered";
import { resolve } from "@/lib/capabilities/tools/resolve";
import { agentCtx, callTool, toolsFor } from "../helpers/agent-tools";

type Described = Parameters<typeof callTool>[0][string];
import { FACTS_LATER } from "../helpers/capability-contract";

/**
 * Capabilities the assistant never reaches, each with a fixed reason. The list
 * only shrinks: a new web-only capability needs a reason here on purpose.
 */
const WEB_ONLY: Record<string, string> = {
  keep_expense_supplier: "screen: the button on an expense",
  add_supplier_contact: "screen: the quick create on the expense form",
  find_contact_by_tax_id: "screen: the tax ID field of the expense form",
  claim_file: "screen: the first step of an upload",
  confirm_file: "screen: the last step of an upload",
  add_document_file: "screen: the file button of an expense",
  remove_document_file: "screen: the file list of an expense",
  create_bill_from_inbox: "screen: the form beside a file in the inbox",
  link_inbox_file: "screen: the panel of that form",
  name_record_supplier: "screen: the button on an inbox card",
  resolve_inbox_flag: "screen: the buttons of an inbox card",
  create_bill_from_record: "screen: the button on an inbox record",
  ignore_inbox_item: "screen: the button on an inbox record",
  confirm_no_vat: "screen: the button on a bill without VAT",
  get_sale_rate: "screen: the rate field of a sale form",
  get_sale_form_options: "screen: the new invoice and quote forms",
  check_bill_match: "screen: the duplicate check of the expense form",
  delete_contact: "never: permanent delete",
  delete_product: "never: permanent delete",
  delete_expense_category: "never: permanent delete",
  delete_mailbox: "never: permanent delete",
  delete_ai_thread: "never: permanent delete",
  reset_demo_organisation: "never: wipes the organisation",
  update_organisation_settings: "never: tax settings",
  search_fiscal_periods: "screen: the periods settings page",
  close_fiscal_period: "never: locks the books",
  reopen_fiscal_period: "never: unlocks closed books",
  disconnect_connected_app: "never: connected apps",
  save_mailbox: "secret: holds a password",
  save_integration_credentials: "secret: holds a tax credential",
  delete_integration_credentials: "secret: a tax credential",
  test_integration_connection: "secret: uses a tax credential",
  save_mydata_credentials: "secret: holds a tax credential",
  delete_mydata_credentials: "secret: a tax credential",
  test_mydata_connection: "secret: uses a tax credential",
  get_mydata_credentials_status: "screen: the settings page of the login",
  sync_mydata_now: "screen: a button of the sync settings",
  rescan_mydata: "screen: a button of the sync settings",
  set_mydata_start_date: "screen: a field of the sync settings",
  preview_mydata_mark_paid: "screen: the first step of mark as paid",
  mark_mydata_imported_paid: "screen: the confirm step of mark as paid",
  get_mydata_batch_invoices: "screen: the history of bulk changes",
  search_mydata_bulk_batches: "screen: the history of bulk changes",
  retry_document_pdf: "screen: the button on a failed PDF",
  create_accountant_share_link: "secret: returns a link and its password",
  email_accountant_share_link: "secret: takes the link's token",
  revoke_accountant_share_link: "screen: the package page",
  start_accountant_package_build: "screen: the package page",
  get_accountant_share_activity: "screen: the package page",
  update_ai_settings: "secret: holds an API key",
  delete_ai_api_key: "secret: an API key",
  test_ai_connection: "secret: uses the API key",
  check_model_capabilities: "secret: uses the API key",
  import_records: "screen: the import wizard",
  preview_import_contacts: "screen: the import wizard",
  lookup_contact_vat: "screen: a form helper",
  preview_invoice_numbering: "screen: the numbering form's live preview",
  test_mailbox_connection: "screen: a form helper",
  list_ai_threads: "screen: the chat's own list",
  get_ai_thread: "screen: the chat's own page",
  resolve_report_period: "screen: a date button of the reports",
  get_pnl_report: "screen: the report page; the agent has the insights",
  export_pnl_csv: "screen: a download",
  get_vat_report: "screen: the report page; the agent has the insights",
  get_dashboard_data: "screen: the dashboard; the agent has the insights",
  has_any_data: "screen: the empty dashboard",
  get_user_preferences: "later #820: the reads of A1b",
};

/**
 * later #820: opens to the agent with the approval cards. The list only shrinks.
 */
const DOCUMENTS_LATER: string[] = [
  "accept_quote",
  "cancel_copy_invoice",
  "convert_quote",
  "create_credit_note",
  "create_issued_credit_note",
  "create_issued_invoice",
  "create_quote",
  "create_supplier_credit",
  "delete_credit_note",
  "delete_invoice",
  "delete_quote",
  "get_bill",
  "get_credit_note",
  "get_invoice",
  "get_payment",
  "get_quote",
  "get_supplier_credit",
  "issue_credit_note",
  "issue_invoice",
  "record_payment_bill",
  "record_payment_invoice",
  "reject_quote",
  "resolve_send_credit_note",
  "resolve_send_invoice",
  "restore_credit_note",
  "restore_invoice",
  "restore_quote",
  "search_bills",
  "search_credit_notes",
  "search_invoices",
  "search_payments",
  "search_quotes",
  "send_credit_note",
  "send_invoice",
  "send_quote",
  "update_bill",
  "update_credit_note",
  "update_invoice",
  "update_quote",
  "update_supplier_credit",
  "void_bill",
  "void_credit_note",
  "void_invoice",
  "void_payment",
  "void_supplier_credit",
];

/**
 * Document kinds and payments without a surface: no channel reaches them. A kind
 * with any surface leaves this rule and needs a reason.
 */
const isClosedDocument = (c: (typeof registry.capabilities)[number]) =>
  c.surfaces.length === 0 &&
  ([...KINDS, "payment"] as string[]).includes(c.entity);

const ctx = agentCtx();
const tools = toolsFor(ctx);
const allText = Object.values(tools)
  .map((t) => t.description)
  .join("\n");

describe("agent tool coverage (AC-1)", () => {
  const reachable = registry.capabilities.filter((c) => offered(ctx, c));

  it("reaches every capability offered to the agent through one call", () => {
    expect(reachable.length).toBeGreaterThan(10);
    for (const cap of reachable) {
      expect(
        resolve(ctx, toolOf(cap), cap.entity, cap.action),
        cap.name,
      ).toEqual({ cap });
      expect(allText, cap.name).toContain(catalogueLine(cap));
    }
  });

  it("gives each call to one capability only", () => {
    const calls = reachable.map(callOf);
    expect(new Set(calls).size).toBe(calls.length);
  });

  it("lists every other capability as web only, with a reason", () => {
    const rest = registry.capabilities
      .filter(
        (c) =>
          c.entity !== "proposal" &&
          !offered(ctx, c) &&
          !isClosedDocument(c) &&
          // No person's channel has a job's command (job-channel.test.ts).
          c.surfaces.join() !== "job",
      )
      .map((c) => c.name)
      .sort();
    // A write without a diff is not offered yet; its own list only shrinks.
    expect(rest).toEqual(
      [...Object.keys(WEB_ONLY), ...FACTS_LATER, ...DOCUMENTS_LATER].sort(),
    );
    for (const reason of Object.values(WEB_ONLY)) {
      expect(reason).toMatch(/^(never|secret|screen|later #\d+): /);
    }
    expect(Object.keys(WEB_ONLY).length).toBeLessThanOrEqual(67);
  });

  it("answering a proposal is never offered to the agent", () => {
    const own = registry.capabilities.filter((c) => c.entity === "proposal");
    expect(own.map((c) => c.name).sort()).toEqual([
      "get_proposal",
      "get_record_name",
      "list_proposals",
      "reject_proposal",
    ]);
    for (const c of own) {
      expect(c.surfaces).toEqual(["web"]);
      expect(offered(ctx, c)).toBe(false);
    }
  });

  it("describes an entity with the full schema of each call", async () => {
    const result = (await callTool(tools, "describe", {
      entity: "product",
    })) as { call: string; input: { properties: object } }[];
    expect(result.map((r) => r.call).sort()).toEqual([
      "create(product)",
      "get(product)",
      "search(product)",
      "update(product)",
    ]);
    const create = result.find((r) => r.call === "create(product)")!;
    expect(Object.keys(create.input.properties)).toContain("unitPrice");
  });

  it("keeps all descriptions under 8 KB and prints the size of the seven", async () => {
    expect(allText.length).toBeLessThan(8 * 1024);
    const bytes = async (name: string) =>
      JSON.stringify({
        name,
        description: tools[name].description,
        parameters: await asSchema(
          (tools[name] as never as { inputSchema: never }).inputSchema,
        ).jsonSchema,
      }).length;
    const sizes = await Promise.all(Object.keys(tools).map(bytes));
    console.log(
      `seven tools: ${Object.keys(tools).length} definitions, ${sizes.reduce((a, b) => a + b, 0)} bytes`,
    );
  });

  it("prints the bytes of the shared tools against one named tool per call", async () => {
    const bytesOf = async (set: Record<string, Described>) =>
      (
        await Promise.all(
          Object.entries(set).map(async ([name, t]) =>
            JSON.stringify({
              name,
              description: t.description,
              parameters: await asSchema(
                (t as never as { inputSchema: never }).inputSchema,
              ).jsonSchema,
            }),
          ),
        )
      ).reduce((n, s) => n + s.length, 0);
    const named = (writes: boolean) =>
      registry.capabilities
        .filter((c) => offered(ctx, c) && (writes || c.effect === "read"))
        .map((c) =>
          JSON.stringify({
            name: c.name,
            description: c.description,
            parameters: inputSchema(c),
          }),
        )
        .reduce((n, s) => n + s.length, 0);
    const shared = {
      reads: await bytesOf(
        createGenericTools(ctx, readRegistry) as Record<string, Described>,
      ),
      all: await bytesOf(tools),
    };
    console.log(
      `set R (reads): shared ${shared.reads} bytes, named ${named(false)} bytes; set W (reads and writes): shared ${shared.all} bytes, named ${named(true)} bytes`,
    );
    expect(shared.reads).toBeGreaterThan(0);
    expect(named(true)).toBeGreaterThan(named(false));
  });
});
