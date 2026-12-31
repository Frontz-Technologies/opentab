import { z } from "zod";
import {
  draftInvoiceArgs,
  draftInvoiceInput,
  previewDraftInvoice,
} from "@/lib/invoicing";
import { defineCapability } from "../../core/define";

/** What the chat card of a draft invoice shows before the user approves it. */
export const previewDraft = defineCapability({
  name: "preview_draft_invoice",
  entity: "ai_thread",
  operation: "act",
  action: "preview_draft",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.write",
  surfaces: ["web"],
  title: "Preview a draft invoice",
  description:
    "The due date, exchange rate and totals a draft would be saved with. Saves nothing.",
  input: draftInvoiceArgs,
  output: z.object({
    dueDate: z.string().nullable(),
    currency: z.string(),
    baseCurrency: z.string(),
    exchangeRate: z.string(),
    netTotal: z.string(),
    vatTotal: z.string(),
    total: z.string(),
  }),
  handler: (ctx, input) =>
    previewDraftInvoice(ctx.db, ctx.principal.orgId, draftInvoiceInput(input)),
});
