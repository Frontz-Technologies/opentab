import { z } from "zod";
import { metaSchema } from "./meta";

export const inputSchema = z.strictObject({
  /** The VAT period that holds today, or the one before it. */
  which: z.enum(["current", "previous"]).default("current"),
});

const row = z.object({
  rate: z.number(),
  label: z.string(),
  taxableBase: z.number(),
  vatAmount: z.number(),
});

export const outputSchema = z.object({
  status: z.enum(["ok", "not_vat_registered", "unsupported_country"]),
  /** Where the registered/not registered answer comes from. */
  registeredSource: z.enum(["setting", "detected"]).nullable(),
  /** Plain-text hint for the reader when there are no figures. */
  note: z.string().nullable(),
  currency: z.string().length(3),
  period: z.object({
    kind: z.enum(["monthly", "quarterly"]),
    /** `default_assumed` when the business has not set its filing period. */
    source: z.enum(["setting", "default_assumed"]),
    start: z.iso.date(),
    end: z.iso.date(),
    /** False until the last day of the period has passed. */
    complete: z.boolean(),
    daysLeft: z.number().int(),
  }),
  figures: z
    .object({
      outputVat: z.array(row),
      inputVat: z.array(row),
      totalOutput: z.number(),
      totalInput: z.number(),
      netPayable: z.number(),
      /** payable: owed to the tax office; credit: more input than output. */
      direction: z.enum(["payable", "credit", "zero"]),
    })
    .nullable(),
  /** Documents that may be missing or wrong, so zero is not read as "none". */
  dataGaps: z
    .object({
      expensesMissingVat: z.number().int(),
      unprocessedSourceRecords: z.number().int(),
      /** Unresolved conflicts on documents dated in the period. */
      openFlags: z.number().int(),
    })
    .nullable(),
  /** No filing deadline is defined for any country yet. */
  dueDate: z.null(),
  dueDateNote: z.string(),
  meta: metaSchema,
});
