import type { SessionContext } from "@/lib/session";
import { createGetRevenueSummaryTool } from "@/lib/ai/tools/get-revenue-summary";
import { createGetExpenseSummaryTool } from "@/lib/ai/tools/get-expense-summary";
import { createGetVatSummaryTool } from "@/lib/ai/tools/get-vat-summary";
import { createGetOutstandingInvoicesTool } from "@/lib/ai/tools/get-outstanding-invoices";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createCreateDraftExpenseTool } from "@/lib/ai/tools/create-draft-expense";
import { getCountryProvider } from "@/lib/country";
import type { AiTool } from "@/lib/country/types";

type CreateToolsOptions = {
  role: SessionContext["role"];
  countryCode?: string | null;
  /** The user's calendar date (YYYY-MM-DD): the day "overdue" is measured on. */
  today?: string;
};

function wrapCountryTool(tool: AiTool, orgId: string) {
  return {
    description: tool.description,
    inputSchema: tool.inputSchema,
    execute: async (input: unknown) => tool.handler(input, { orgId }),
  };
}

export function createTools(
  orgId: string,
  _options: CreateToolsOptions = { role: "owner" },
) {
  const readTools = {
    getRevenueSummary: createGetRevenueSummaryTool(orgId, _options.today),
    getExpenseSummary: createGetExpenseSummaryTool(orgId, _options.today),
    getVatSummary: createGetVatSummaryTool(orgId, _options.today),
    getOutstandingInvoices: createGetOutstandingInvoicesTool(
      orgId,
      _options.today,
    ),
  };

  const base =
    _options.role === "accountant"
      ? { ...readTools }
      : {
          ...readTools,
          createDraftInvoice: createCreateDraftInvoiceTool(orgId),
          createDraftExpense: createCreateDraftExpenseTool(orgId),
        };

  const provider = getCountryProvider(_options.countryCode ?? null);
  const countryTools: Record<string, unknown> = {};
  for (const tool of provider.aiTools ?? []) {
    countryTools[tool.name] = wrapCountryTool(tool, orgId);
  }
  for (const integration of provider.integrations) {
    for (const tool of integration.aiTools ?? []) {
      countryTools[tool.name] = wrapCountryTool(tool, orgId);
    }
  }

  return { ...base, ...countryTools } as typeof base;
}
