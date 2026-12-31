import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";
import { createBookExpenseTool } from "@/lib/ai/tools/book-expense";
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
 * Chat tools: the shared tools for reading, and the two writing tools for roles
 * that may write (a draft invoice, an expense to book). The shared tools come last so nothing can shadow their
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
    bookExpense: createBookExpenseTool(ctx),
  };
  const writeTools = can(options.role, "books.write") ? drafts : {};

  return {
    ...writeTools,
    ...createGenericTools(ctx, readRegistry),
  } as typeof drafts;
}
