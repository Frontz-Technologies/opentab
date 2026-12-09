import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createCreateDraftExpenseTool } from "@/lib/ai/tools/create-draft-expense";
import { getCountryProvider } from "@/lib/country";
import type { AiTool } from "@/lib/country/types";
import {
  catalogueTools,
  toAiSdkTools,
  type ToolContext,
} from "@/lib/tool-catalogue";

type CreateToolsOptions = {
  role: SessionContext["role"];
  countryCode?: string | null;
};

function wrapCountryTool(tool: AiTool, orgId: string) {
  return {
    description: tool.description,
    inputSchema: tool.inputSchema,
    execute: async (input: unknown) => tool.handler(input, { orgId }),
  };
}

/**
 * The chat's tools: the read-only catalogue (the same code the report pages
 * use), the draft tools for roles that may write, and the country tools. The
 * catalogue comes last, so no other tool can replace one of its names.
 */
export function createTools(
  ctx: ToolContext,
  options: CreateToolsOptions = { role: "owner" },
) {
  const orgId = ctx.orgId;
  const drafts = {
    createDraftInvoice: createCreateDraftInvoiceTool(orgId),
    createDraftExpense: createCreateDraftExpenseTool(orgId),
  };
  const writeTools = options.role === "accountant" ? {} : drafts;

  const provider = getCountryProvider(options.countryCode ?? null);
  const countryTools: Record<string, unknown> = {};
  for (const tool of provider.aiTools ?? []) {
    countryTools[tool.name] = wrapCountryTool(tool, orgId);
  }
  for (const integration of provider.integrations) {
    for (const tool of integration.aiTools ?? []) {
      countryTools[tool.name] = wrapCountryTool(tool, orgId);
    }
  }

  return {
    ...writeTools,
    ...countryTools,
    ...toAiSdkTools(catalogueTools, ctx),
  } as typeof drafts;
}
