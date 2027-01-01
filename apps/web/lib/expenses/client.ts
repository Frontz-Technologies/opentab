/** What the browser takes from expenses: no database and no server module. */
export { buildAutofilledLineItems } from "./autofill-line-items";
export {
  acceptExtractionPreview,
  discardPreview,
  emptyReceiptOrigin,
  exitFieldPreview,
  exitItemPreview,
  recordReceiptOrigin,
  recordVatMatch,
  releaseSupplierPreview,
  removeReceiptValues,
  type CurrentFormState,
  type PreviewableFieldName,
  type Snapshot,
} from "./extraction-preview-state";
export { GROUP_TYPE_MARKER } from "./group-type";
export { decidePriceBasis } from "./price-basis";
export { receiptNoticeOf, type ReceiptNotice } from "./receipt-notice";
