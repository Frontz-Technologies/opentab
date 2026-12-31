/**
 * The one way bytes get into the `file` table: a row is claimed and committed,
 * the bytes are stored, the row is confirmed. No object exists without a row,
 * and a storage key is never used twice. A daily sweep removes what nothing
 * uses any more.
 *
 * @example
 *   import { uploadFile } from "@/lib/files";
 *
 *   const { id } = await uploadFile(scope, orgId, { bytes, mime, ext, name });
 */
export {
  claimFile,
  confirmFile,
  factsOf,
  putClaimedFile,
  uploadFile,
} from "./upload";
export { sweepOrgFiles } from "./sweep";
export type { FileFacts, FileScope, NewUpload } from "./upload";
