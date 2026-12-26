import { z } from "zod";
import { activities } from "@opentab/db/schema";

export { activities };
export type { Activity, NewActivity } from "@opentab/db/schema";

// Polymorphic entity tag. Invoice, credit_note, expense, import and accountant_package are written today; document is for #817.
export const ENTITY_TYPE = {
  INVOICE: "invoice",
  CREDIT_NOTE: "credit_note",
  EXPENSE: "expense",
  IMPORT: "import",
  ACCOUNTANT_PACKAGE: "accountant_package",
  DOCUMENT: "document",
} as const;

export type EntityType = (typeof ENTITY_TYPE)[keyof typeof ENTITY_TYPE];

// Closed union of audit events v1 emits; strict so a writer typo fails to
// compile. Names follow `<entity>.<verb>` (invoice.*, mydata.*).
export const ACTIVITY_TYPE = {
  INVOICE_CREATED: "invoice.created",
  INVOICE_UPDATED: "invoice.updated",
  INVOICE_PUBLISHED: "invoice.published",
  INVOICE_SENT: "invoice.sent",
  INVOICE_PAID: "invoice.paid",
  INVOICE_CANCELLED: "invoice.cancelled",
  INVOICE_DELETED: "invoice.deleted",
  CREDIT_NOTE_CREATED: "credit_note.created",
  CREDIT_NOTE_PUBLISHED: "credit_note.published",
  CREDIT_NOTE_SENT: "credit_note.sent",
  CREDIT_NOTE_CANCELLED: "credit_note.cancelled",
  CREDIT_NOTE_DELETED: "credit_note.deleted",
  MYDATA_SUBMITTED: "mydata.submitted",
  MYDATA_CONFIRMED: "mydata.confirmed",
  MYDATA_FAILED: "mydata.failed",
  IMPORT_RUN_COMPLETED: "import.run_completed",
  SHARE_CREATED: "accountant_package.share_created",
  SHARE_OPENED: "accountant_package.share_opened",
  SHARE_DOWNLOADED: "accountant_package.share_downloaded",
  SHARE_EMAILED: "accountant_package.share_emailed",
  SHARE_LOCKED: "accountant_package.share_locked",
  SHARE_REVOKED: "accountant_package.share_revoked",
  MYDATA_BULK_PAID: "mydata.bulk_paid",
  EXPENSE_LINES_REPLACED: "expense.lines_replaced",
  DOCUMENT_CREATED: "document.created",
  DOCUMENT_UPDATED: "document.updated",
  DOCUMENT_ISSUED: "document.issued",
  DOCUMENT_SENT: "document.sent",
  DOCUMENT_VOIDED: "document.voided",
  DOCUMENT_DELETED: "document.deleted",
  DOCUMENT_RESTORED: "document.restored",
  DOCUMENT_PAID: "document.paid",
  DOCUMENT_PAYMENT_VOIDED: "document.payment_voided",
  DOCUMENT_SUBMISSION_RESOLVED: "document.submission_resolved",
} as const;

export type ActivityType = (typeof ACTIVITY_TYPE)[keyof typeof ACTIVITY_TYPE];

export const createActivitySchema = z.object({
  orgId: z.string().uuid(),
  entityType: z.enum([
    ENTITY_TYPE.INVOICE,
    ENTITY_TYPE.CREDIT_NOTE,
    ENTITY_TYPE.EXPENSE,
    ENTITY_TYPE.IMPORT,
    ENTITY_TYPE.ACCOUNTANT_PACKAGE,
    ENTITY_TYPE.DOCUMENT,
  ]),
  entityId: z.string().uuid(),
  userId: z.string().nullable(),
  type: z.enum(
    Object.values(ACTIVITY_TYPE) as [ActivityType, ...ActivityType[]],
  ),
  payload: z.record(z.string(), z.unknown()).optional(),
});

// What `expense.lines_replaced` stores: the record that replaced the lines, the
// expense as it was (so the typed values can be read back) and as it is now.
export const expenseLinesReplacedPayloadSchema = z.object({
  inboundDocumentId: z.string().uuid(),
  oldSubtotal: z.string(),
  oldVat: z.string(),
  oldTotal: z.string(),
  oldUsesInclusiveTax: z.boolean(),
  newSubtotal: z.string(),
  newVat: z.string(),
  newTotal: z.string(),
  oldLines: z.array(
    z.object({
      name: z.string(),
      description: z.string().nullable(),
      quantity: z.string(),
      unitPrice: z.string(),
      taxRate: z.string(),
      taxAmount: z.string(),
      lineTotal: z.string(),
    }),
  ),
});

export type ExpenseLinesReplacedPayload = z.infer<
  typeof expenseLinesReplacedPayloadSchema
>;
