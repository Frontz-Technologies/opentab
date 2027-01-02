/**
 * The pure part of invoicing: the index renders PDFs on the server, so a
 * browser bundle imports this.
 *
 * @example
 *   import { saleErrorKey, toSaleInput } from "@/lib/invoicing/client";
 */
export { purchaseErrorKey, saleErrorKey } from "./sale-error-key";
export { saleFormRefusal, toSaleInput, toQuoteInput } from "./sale-form-input";
export {
  billFormAmounts,
  otherTaxFigures,
  recordedTotal,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "./bill-form-input";
export { toCreditInput, creditFormStart } from "./credit-form";
export type { CreditSource, CreditFormStart } from "./credit-form";
