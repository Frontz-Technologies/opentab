/**
 * The files of an expense and the claim of a receipt that has none yet. The
 * bytes are `lib/files`.
 *
 * @example
 *   const files = await listDocumentFiles(db, orgId, documentId);
 */
export {
  attachReceiptFile,
  claimReceipt,
  listDocumentFiles,
  MAX_DOCUMENT_FILES,
  removeDocumentFile,
} from "./document-files";
export type { ReceiptRefusal } from "./document-files";
