import type { SessionContext } from "@/lib/session";
import { createCreateDraftInvoiceTool } from "./tools/create-draft-invoice";
import { createBookExpenseTool } from "./tools/book-expense";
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
 * Chat tools: the shared reading tools, plus two for roles that may write, which
 * only store a proposal. Shared tools come last so nothing shadows them.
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
