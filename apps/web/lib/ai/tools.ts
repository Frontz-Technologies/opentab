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
 * that may write (a draft invoice, an expense to book); both only store a
 * proposal. The shared tools come last so nothing can shadow their names. They
 * run on the registry without its writes.
 */
export function createTools(
  ctx: ExecutionContext,
  options: CreateToolsOptions,
) {
  const proposing = {
    createDraftInvoice: createCreateDraftInvoiceTool(ctx),
    bookExpense: createBookExpenseTool(ctx),
  };
  const writeTools = can(options.role, "books.write") ? proposing : {};

  return {
    ...writeTools,
    ...createGenericTools(ctx, readRegistry),
  } as typeof proposing;
}
