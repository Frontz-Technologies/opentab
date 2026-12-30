import { z } from "zod";
import {
  DEFAULT_PREFIX,
  nextNumber,
  readSeries,
  saveSeries,
} from "@/lib/books";
import { formatInvoiceNumber } from "@/lib/sequences";
import { updateInvoiceNumberingSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { todayFor } from "../core/context";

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
  surfaces: ["web", "agent"],
  revalidate: () => ["/settings/numbering"],
  handler: async (ctx, data) => {
    // Only the fields the caller sent: drizzle leaves an undefined value out of
    // `values` and `set`.
    const fields = {
      prefix: data.prefix,
      digitCount: data.digitCount,
      includeYear: data.includeYear,
      pattern: data.pattern,
    };
    const row = await saveSeries(
      ctx.db,
      ctx.principal.orgId,
      "invoice",
      fields,
    );
    return {
      prefix: row.prefix,
      digitCount: row.digitCount,
      includeYear: row.includeYear,
      pattern: row.pattern,
    };
  },
});

const previewInvoiceNumbering = defineCapability({
  name: "preview_invoice_numbering",
  entity: "invoice_numbering",
  operation: "get",
  effect: "read",
  title: "Preview invoice number",
  description:
    "Reads the number and counter the next invoice would get for the numbering format sent, on today's date in the user's time zone. Send only the fields to preview.",
  input: updateInvoiceNumberingSchema,
  output: z.object({ number: z.string(), counter: z.number().int() }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  handler: async (ctx, data) => {
    const row = await readSeries(ctx.db, ctx.principal.orgId, "invoice");
    const format = {
      prefix: data.prefix ?? row?.prefix ?? DEFAULT_PREFIX.invoice ?? "",
      digitCount: data.digitCount ?? row?.digitCount ?? 4,
      includeYear: data.includeYear ?? row?.includeYear ?? false,
      pattern:
        data.pattern !== undefined ? data.pattern : (row?.pattern ?? null),
    };
    const today = todayFor(ctx);
    const [year, month] = today.split("-").map(Number);
    const counter = await nextNumber(
      ctx.db,
      ctx.principal.orgId,
      "invoice",
      today,
      format,
    );
    return {
      number: formatInvoiceNumber({
        ...format,
        nextNumber: counter,
        year,
        month,
      }),
      counter,
    };
  },
});

export const invoiceNumberingArea = {
  entities: [invoiceNumberingEntity],
  capabilities: [previewInvoiceNumbering, updateInvoiceNumbering],
};
