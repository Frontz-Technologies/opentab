import { invoices } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { assertNotExternal } from "./assert-not-external";
import { assignNumberIfMissing, type DbOrTx } from "./assign-document-number";

// Idempotent invoice-number reservation. Called from publishInvoice
// / sendInvoice / createInvoice(publish=true). Drafts do not hold a
// number until they transition out of DRAFT. An external invoice keeps the
// number of the system that issued it, even when that number is missing:
// it never takes one from here.
//
// dbInstance is parameterised so unit tests can pass a PGlite db.
export function assignInvoiceNumberIfMissing(
  invoiceId: string,
  orgId: string,
  dbInstance: DbOrTx = db,
): Promise<string> {
  return assignNumberIfMissing(
    {
      table: invoices,
      numberKey: "invoiceNumber",
      type: "invoice",
      label: "assignInvoiceNumberIfMissing: invoice",
      refuseExternal: assertNotExternal,
    },
    invoiceId,
    orgId,
    dbInstance,
  );
}
