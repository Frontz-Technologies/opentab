/**
 * The files of an expense: what goes on it and comes off, and the store of a
 * receipt whose expense does not exist yet. The bytes themselves are
 * `lib/files`.
 *
 * @example
 *   import { listDocumentFiles } from "@/lib/document-files";
 *
 *   const files = await listDocumentFiles(db, orgId, documentId);
 */
export {
  addDocumentFile,
  attachReceiptFile,
  listDocumentFiles,
  MAX_DOCUMENT_FILES,
  removeDocumentFile,
  storeReceiptFile,
} from "./document-files";
export type {
  AddDocumentFileResult,
  RemoveDocumentFileResult,
  StoreReceiptResult,
} from "./document-files";
