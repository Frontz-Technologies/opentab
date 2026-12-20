import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createCreateDraftExpenseTool } from "@/lib/ai/tools/create-draft-expense";
import { can } from "@/lib/permissions";
import {
  catalogueTools,
  toAiSdkTools,
  type ToolContext,
} from "@/lib/tool-catalogue";

type CreateToolsOptions = {
  role: SessionContext["role"];
  countryCode?: string | null;
};

/**
 * Chat tools: read-only catalogue, draft tools for roles that may write, and
 * country tools. The catalogue comes last so nothing can shadow its names.
 */
export function createTools(ctx: ToolContext, options: CreateToolsOptions) {
  const orgId = ctx.orgId;
  const drafts = {
    createDraftInvoice: createCreateDraftInvoiceTool(orgId),
    createDraftExpense: createCreateDraftExpenseTool(orgId),
  };
  const writeTools = can(options.role, "books.write") ? drafts : {};

  return {
    ...writeTools,
    ...toAiSdkTools(catalogueTools, ctx),
  } as typeof drafts;
}
