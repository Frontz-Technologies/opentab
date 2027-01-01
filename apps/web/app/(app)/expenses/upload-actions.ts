"use server";

import {
  CapabilityError,
  reasonError,
  toErrorDto,
  type CapabilityErrorCode,
  type CapabilityResult,
} from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";
import { checkReceiptFile } from "@/lib/expenses/file-checks";
import { readReceipt, type ReceiptRead } from "@/lib/expenses/read-receipt";
import { factsOf, putClaimedFile } from "@/lib/files";
import { createLogger } from "@/lib/logging";
import { authorizeSession } from "@/lib/authorize";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { StorageLimitError } from "@/lib/storage";
import { inOrg } from "@/lib/tenancy";

// A file's bytes cannot be the input of a capability: the two database writes
// of an upload are capabilities, and the bytes are stored between them.

const log = createLogger("upload-actions");

export interface UploadedFile {
  fileId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export type UploadedReceipt = ReceiptRead & UploadedFile;

const refused = (reason: string, code: CapabilityErrorCode) => ({
  ok: false as const,
  error: toErrorDto(reasonError(code, `Refused: ${reason}`, reason)),
});

type Stored = UploadedFile & {
  bytes: Buffer;
  tenant: { orgId: string; userId: string };
};

async function store(
  form: FormData,
  { receipt = false } = {},
): Promise<CapabilityResult<Stored>> {
  // Asked before a byte is read; the claim asks again and audits.
  const session = await authorizeSession("books.write");
  if (!session) {
    return {
      ok: false,
      error: toErrorDto(new CapabilityError("forbidden", "Not allowed")),
    };
  }
  const file = form.get("file");
  if (!(file instanceof File)) return refused("file_empty", "invalid_input");
  // Refused before the bytes are read.
  if (file.size > MAX_RECEIPT_BYTES) {
    return refused("file_too_large", "invalid_input");
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const check = checkReceiptFile(bytes);
  if (!check.ok) {
    return refused(
      { empty: "file_empty", tooLarge: "file_too_large", type: "file_type" }[
        check.code
      ],
      "invalid_input",
    );
  }
  const { mime, ext } = check;
  const { sha256, size } = factsOf({ bytes, mime, ext, name: file.name });
  const claimed = await runAction("claim_file", {
    sha256,
    size,
    mime,
    name: file.name,
    receiptOf: receipt
      ? form.get("for") === "supplier_credit"
        ? "supplier_credit"
        : "bill"
      : undefined,
  });
  if (!claimed.ok) return claimed;
  const { fileId, storageKey } = claimed.data;
  try {
    await putClaimedFile(storageKey, bytes);
  } catch (err) {
    if (err instanceof StorageLimitError) {
      return refused("demo_storage", "unavailable");
    }
    log.error("expense file store failed", {
      fileId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return refused("upload_failed", "external_failed");
  }
  const confirmed = await runAction("confirm_file", { fileId, storageKey });
  if (!confirmed.ok) return confirmed;
  return {
    ok: true,
    data: {
      fileId,
      fileName: file.name,
      fileSize: size,
      mimeType: mime,
      bytes,
      tenant: { orgId: session.org.id, userId: session.user.id },
    },
  };
}

/** Stores the file in the form field `file`; `add_document_file` puts it on an expense. */
export async function uploadFile(
  form: FormData,
): Promise<CapabilityResult<UploadedFile>> {
  const stored = await store(form);
  if (!stored.ok) return stored;
  const { bytes: _bytes, tenant: _tenant, ...data } = stored.data;
  return { ok: true, data };
}

/**
 * Stores the receipt of a new expense and reads it; the save of the expense
 * takes the file. The form field `for` names a supplier credit.
 */
export async function uploadReceipt(
  form: FormData,
): Promise<CapabilityResult<UploadedReceipt>> {
  const stored = await store(form, { receipt: true });
  if (!stored.ok) return stored;
  const { bytes, tenant, ...data } = stored.data;
  const read = await readReceipt((fn) => inOrg(tenant, fn), tenant.orgId, {
    bytes,
    mimeType: data.mimeType,
  });
  return { ok: true, data: { ...data, ...read } };
}
