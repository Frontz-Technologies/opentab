import { z } from "zod";
import { invoiceSequences } from "@opentab/db/schema";
import { updateInvoiceNumberingSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";

const invoiceNumberingEntity = defineEntity({
  name: "invoice_numbering",
  title: "Invoice numbering",
  description: "How invoice numbers are built for the organisation.",
  singleton: true,
});

const invoiceNumberingOutput = z.object({
  prefix: z.string(),
  digitCount: z.number().int(),
  includeYear: z.boolean(),
  pattern: z.string().nullable(),
});

const updateInvoiceNumbering = defineCapability({
  name: "update_invoice_numbering",
  entity: "invoice_numbering",
  operation: "update",
  effect: "write",
  title: "Update invoice numbering",
  description:
    "Changes how invoice numbers look. Send only the fields to change.",
  input: updateInvoiceNumberingSchema,
  output: invoiceNumberingOutput,
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web", "agent", "mcp"],
  revalidate: () => ["/settings/numbering"],
  handler: async (ctx, data) => {
    // Only the fields the caller sent: drizzle leaves an undefined value out of
    // `values` and `set`. Upsert on the unique (orgId, type) index, because a
    // select-then-insert races when two first saves on a new org both insert.
    const fields = {
      prefix: data.prefix,
      digitCount: data.digitCount,
      includeYear: data.includeYear,
      pattern: data.pattern,
    };
    const hasFields = Object.values(fields).some((v) => v !== undefined);
    const [row] = await ctx.db
      .insert(invoiceSequences)
      .values({ orgId: ctx.principal.orgId, type: "invoice", ...fields })
      .onConflictDoUpdate({
        target: [invoiceSequences.orgId, invoiceSequences.type],
        set: hasFields ? fields : { type: "invoice" },
      })
      .returning();
    return {
      prefix: row.prefix,
      digitCount: row.digitCount,
      includeYear: row.includeYear,
      pattern: row.pattern,
    };
  },
});

export const invoiceNumberingArea = {
  entities: [invoiceNumberingEntity],
  capabilities: [updateInvoiceNumbering],
};
