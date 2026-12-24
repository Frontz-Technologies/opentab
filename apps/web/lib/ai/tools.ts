import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createCreateDraftExpenseTool } from "@/lib/ai/tools/create-draft-expense";
import { can } from "@/lib/permissions";
import { toAiSdkTools, type ExecutionContext } from "@/lib/capabilities";

type CreateToolsOptions = {
  role: SessionContext["role"];
};

/**
 * Chat tools: read-only registry queries, and draft tools for roles that may write. The queries come last so nothing can shadow its names.
 */
export function createTools(
  ctx: ExecutionContext,
  options: CreateToolsOptions,
) {
  const orgId = ctx.principal.orgId;
  const drafts = {
    createDraftInvoice: createCreateDraftInvoiceTool(orgId),
    createDraftExpense: createCreateDraftExpenseTool(ctx.db, orgId),
  };
  const writeTools = can(options.role, "books.write") ? drafts : {};

  return {
    ...writeTools,
    ...toAiSdkTools(ctx),
  } as typeof drafts;
}
