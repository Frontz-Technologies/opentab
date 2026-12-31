/**
 * The files of an expense: what may go on it, what comes off, and the claim of
 * a receipt whose expense does not exist yet. The bytes themselves are
 * `lib/files`.
 *
 * @example
 *   import { listDocumentFiles } from "@/lib/document-files";
 *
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
