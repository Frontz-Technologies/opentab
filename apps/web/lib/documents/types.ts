import { z } from "zod";
import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";

const sources = Object.values(INBOUND_DOCUMENT_SOURCE) as [string, ...string[]];

/** A source record, already normalised by its connector. */
export const sourceRecordSchema = z.object({
  source: z.enum(sources),
  externalRef: z.string().min(1).max(255),
  kind: z.string().min(1).max(50),
  counterpartyTaxId: z.string().max(50).nullish(),
  counterpartyName: z.string().max(255).nullish(),
  /** Gross total, non-negative decimal with at most two places. */
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
  currency: z.string().length(3).nullish(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Series and number joined by the caller, as printed. */
  documentNumber: z.string().max(100).nullish(),
  rawPayload: z.unknown().optional(),
  file: z
    .object({
      buffer: z.instanceof(Buffer),
      name: z.string().min(1).max(255),
      mimeType: z.string().min(1).max(100),
    })
    .optional(),
});

export type SourceRecordInput = z.input<typeof sourceRecordSchema>;
export type SourceRecord = z.output<typeof sourceRecordSchema>;

export type IngestOutcome =
  | { kind: "created"; inboundDocumentId: string; expenseId: string }
  | {
      kind: "linked";
      inboundDocumentId: string;
      expenseId?: string;
      invoiceId?: string;
    }
  | { kind: "flagged"; inboundDocumentId: string; flagIds: string[] }
  | { kind: "duplicate"; inboundDocumentId: string }
  | { kind: "ignored"; inboundDocumentId: string }
  // Issued record with no canonical match: kept for review, nothing is created.
  | { kind: "unmatched"; inboundDocumentId: string };

export type ExceptionKind =
  | "expense_missing_receipt"
  | "expense_missing_category"
  | "expense_missing_vat"
  | "issued_missing_pdf"
  | "received_missing_pdf"
  | "unprocessed_source_record"
  | "open_flag";

export type ExceptionRow = {
  kind: ExceptionKind;
  expenseId: string | null;
  invoiceId: string | null;
  inboundDocumentId: string | null;
  flagId: string | null;
  /** ISO date used for the period filter, when the row has one. */
  date: string | null;
};

export type DocumentRow = {
  type: "expense" | "invoice" | "source";
  id: string;
  date: string;
  number: string | null;
  counterparty: string | null;
  amount: string;
  currency: string | null;
  /** Distinct origins: "opentab" for in-app records plus linked source names. */
  foundIn: string[];
};
