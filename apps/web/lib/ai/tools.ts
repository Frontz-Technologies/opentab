import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createCreateDraftExpenseTool } from "@/lib/ai/tools/create-draft-expense";
import { can } from "@/lib/permissions";
import {
  createGenericTools,
  readRegistry,
  type ExecutionContext,
} from "@/lib/capabilities";

type CreateToolsOptions = {
  role: SessionContext["role"];
};

/**
 * Chat tools: the shared tools for reading, and the two draft tools for roles
 * that may write. The shared tools come last so nothing can shadow their
 * names. They run on the registry without its writes until the chat's writes
 * go through the approval gate.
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
    ...createGenericTools(ctx, readRegistry),
  } as typeof drafts;
}
