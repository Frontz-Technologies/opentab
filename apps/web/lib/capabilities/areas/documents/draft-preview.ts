import { z } from "zod";
import {
  draftInvoiceArgs,
  draftInvoiceInput,
  previewDraftInvoice,
} from "@/lib/invoicing";
import { defineCapability } from "../../core/define";
import { lookUpRate } from "./rate";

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
  // The rate service may be called: before any transaction opens.
  prepare: (input, orgId) => {
    const { currencyCode, issueDate } = draftInvoiceInput(input);
    return lookUpRate(orgId, { currency: currencyCode, date: issueDate });
  },
  handler: (ctx, input, looked) =>
    previewDraftInvoice(
      ctx.db,
      ctx.principal.orgId,
      draftInvoiceInput(input),
      looked?.rate,
    ),
});
