import {
  identityFromFields,
  type DocumentIdentity,
  type ReconciledDoc,
} from "@/lib/documents";
import { insertDraftExpense, type PreparedDraftExpense } from "@/lib/expenses";

/** What the engine compares for an expense a person typed. */
export function typedIdentity(
  prepared: PreparedDraftExpense,
  countryCode: string | null,
): DocumentIdentity {
  const { data, totals } = prepared;
  return identityFromFields(
    {
      direction: "purchase",
      docType: Number(totals.total) < 0 ? "credit_note" : "invoice",
      partyTaxId: data.contactVatNumber || prepared.contactVatNumber,
      partyName: data.contactName || prepared.contactDisplayName,
      number: data.supplierInvoiceNumber,
      issueDate: data.expenseDate,
      currency: prepared.currencyCode,
      amount: totals.total,
      bookedVat: totals.taxAmount,
    },
    countryCode,
  );
}

/** The typed expense as `applyChecked` writes it, in the caller's transaction. */
export function typedDoc(
  orgId: string,
  prepared: PreparedDraftExpense,
  countryCode: string | null,
): ReconciledDoc {
  return {
    entity: "expense",
    identity: typedIdentity(prepared, countryCode),
    insert: async (tx, key) =>
      (
        await insertDraftExpense(tx, orgId, prepared, {
          importIdempotencyKey: key,
        })
      ).expense.id,
  };
}
