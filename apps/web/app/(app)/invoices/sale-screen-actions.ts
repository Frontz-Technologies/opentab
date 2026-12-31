import {
  deleteCreditNote,
  deleteInvoice,
  issueCreditNote,
  issueInvoice,
  restoreCreditNote,
  restoreInvoice,
  sendCreditNote,
  sendInvoice,
  voidCreditNote,
  voidInvoice,
} from "./sale-actions";
import type { IssuedSaleKind } from "./sale-screen";

/** The actions of a button, per kind of issued document. */
export function saleActionsOf(kind: IssuedSaleKind) {
  return kind === "credit_note"
    ? {
        issue: issueCreditNote,
        send: sendCreditNote,
        cancel: voidCreditNote,
        remove: deleteCreditNote,
        restore: restoreCreditNote,
      }
    : {
        issue: issueInvoice,
        send: sendInvoice,
        cancel: voidInvoice,
        remove: deleteInvoice,
        restore: restoreInvoice,
      };
}
