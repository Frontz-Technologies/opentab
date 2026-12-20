import { z } from "zod";

const identifierSchema = z.object({
  /** Scheme of the id, `<country>:<name>`, for example `gr:gemi`. */
  scheme: z.string().min(1),
  value: z.string().min(1),
});

/** One tax row of a line. Mirrors a `document_line_tax` row. */
const lineTaxSchema = z.object({
  taxType: z.string().min(1),
  categoryCode: z.string().min(1),
  /** Percent, as a decimal string. */
  rate: z.string(),
  base: z.string(),
  amount: z.string(),
  /** Exemption reason code (VATEX), when the line is exempt. */
  exemptionCode: z.string().nullable(),
});

const lineSchema = z.object({
  description: z.string(),
  quantity: z.string(),
  unitCode: z.string().nullable(),
  net: z.string(),
  taxes: z.array(lineTaxSchema),
});

/**
 * A document that came from outside, in no country's format: what an
 * integration hands to the core inbox. Money is decimal strings.
 */
export const sourceDocumentSchema = z.object({
  kind: z.enum(["invoice", "credit_note", "debit_note", "receipt"]),
  direction: z.enum(["issued", "received"]),
  number: z.string().nullable(),
  issueDate: z.string(),
  currency: z.string().length(3),
  counterparty: z.object({
    name: z.string().nullable(),
    taxId: z.string().nullable(),
    country: z.string().length(2).nullable(),
    identifiers: z.array(identifierSchema),
  }),
  lines: z.array(lineSchema),
  totals: z.object({ net: z.string(), tax: z.string(), gross: z.string() }),
  /** Ids the authority gave it, for example `{ uid, mark }` in Greece. */
  externalRefs: z.record(z.string(), z.string()),
  /** External reference of the document this one cancels or corrects. */
  cancelsRef: z.string().nullable(),
});

export type SourceDocument = z.infer<typeof sourceDocumentSchema>;
export type SourceDocumentLine = SourceDocument["lines"][number];
export type SourceDocumentLineTax = SourceDocumentLine["taxes"][number];
