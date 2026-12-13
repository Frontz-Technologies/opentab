import { creditNotes } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { assertCreditNoteNotExternal } from "@/lib/invoicing/assert-credit-note-not-external";
import { assignNumberIfMissing, type DbOrTx } from "./assign-document-number";

// Idempotent credit-note number reservation. Same rules as the invoice
// helper (see assign-document-number.ts), with the sequence of type
// 'credit_note'. A document issued elsewhere keeps the number it has,
// or none.
//
// dbInstance is parameterised so unit tests can pass a PGlite db.
export function assignCreditNoteNumberIfMissing(
  creditNoteId: string,
  orgId: string,
  dbInstance: DbOrTx = db,
): Promise<string> {
  return assignNumberIfMissing(
    {
      table: creditNotes,
      numberKey: "creditNoteNumber",
      type: "credit_note",
      label: "assignCreditNoteNumberIfMissing: credit note",
      refuseExternal: assertCreditNoteNotExternal,
    },
    creditNoteId,
    orgId,
    dbInstance,
  );
}
