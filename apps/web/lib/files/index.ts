/**
 * The one way bytes get into `file`: claim, commit, store, confirm. No object
 * without a row, and a storage key is never used twice.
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
export type { FileFacts, FileScope } from "./upload";
