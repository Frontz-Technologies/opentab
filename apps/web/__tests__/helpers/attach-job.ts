import { uploadFile } from "@/lib/files";
import { safeExtension } from "@/lib/storage";
import { inOrg } from "@/lib/tenancy";
import { attachFetchedPdf } from "@/lib/worker/document-fetch";

/** Stores bytes and attaches them to a record's document as the fetch job does. */
export async function storeAndAttach(
  orgId: string,
  rowId: string,
  bytes: Buffer,
) {
  const { id } = await uploadFile((fn) => inOrg({ orgId }, fn), orgId, {
    bytes,
    name: "a.pdf",
    mime: "application/pdf",
    ext: safeExtension("a.pdf"),
  });
  return attachFetchedPdf(orgId, rowId, id);
}
