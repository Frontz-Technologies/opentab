"use server";

import { z } from "zod";
import {
  attachReceiptFile,
  storeReceiptFile,
} from "@/lib/expenses/document-files";
import type { FileScope } from "@/lib/files";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { readReceipt, type ReceiptRead } from "@/lib/expenses/read-receipt";
import { authorizeSession } from "@/lib/permissions";
import { inOrg } from "@/lib/tenancy";
import { revalidatePath } from "next/cache";

/** A refusal is a code of `expenses.fileError`; `documentId` names the expense that has the file. */
type Refusal = {
  ok: false;
  code: string;
  documentId?: string;
  inboxId?: string;
};

export type UploadedReceipt = ReceiptRead & {
  ok: true;
  fileId: string;
  fileName: string;
  fileSize: number;
};

const refused = (
  code: string,
  documentId?: string,
  inboxId?: string,
): Refusal => ({
  ok: false,
  code,
  ...(documentId && { documentId }),
  ...(inboxId && { inboxId }),
});

async function writer() {
  const session = await authorizeSession("books.write");
  if (!session) return null;
  const tenant = { orgId: session.org.id, userId: session.user.id };
  const scope: FileScope = (fn) => inOrg(tenant, fn);
  return { orgId: session.org.id, scope };
}

/**
 * Stores the receipt of a new expense and reads it. The expense takes the file
 * in the transaction that makes it; one never saved leaves a stored file, as
 * nothing removes unused files yet.
 */
export async function uploadReceipt(
  form: FormData,
): Promise<UploadedReceipt | Refusal> {
  const who = await writer();
  if (!who) return refused("forbidden");
  const file = form.get("file");
  if (!(file instanceof File)) return refused("failed");
  // Refused before the bytes are read.
  if (file.size > MAX_RECEIPT_BYTES) return refused("tooLarge");
  const bytes = Buffer.from(await file.arrayBuffer());
  const stored = await storeReceiptFile(
    who.scope,
    who.orgId,
    { bytes, name: file.name },
    { forCredit: form.get("for") === "supplier_credit" },
  );
  if (stored.kind === "refused") {
    return refused(stored.code, stored.documentId, stored.inboxId);
  }
  const read = await readReceipt(who.scope, who.orgId, {
    bytes,
    mimeType: stored.mimeType,
  });
  return {
    ok: true,
    fileId: stored.fileId,
    fileName: file.name,
    fileSize: bytes.length,
    ...read,
  };
}

/** "Add my file to it" of the match panel: the uploaded receipt goes to that expense. */
export async function addReceiptToDocument(
  raw: unknown,
): Promise<{ ok: true } | Refusal> {
  const who = await writer();
  if (!who) return refused("forbidden");
  const parsed = z
    .strictObject({ documentId: z.uuid(), fileId: z.uuid() })
    .safeParse(raw);
  if (!parsed.success) return refused("failed");
  const { documentId, fileId } = parsed.data;
  const added = await who.scope((db) =>
    attachReceiptFile(db, who.orgId, documentId, fileId),
  );
  // Clicking again after a lost answer finds it there: that is what was asked.
  if (added.kind === "refused" && added.code !== "alreadyAttached") {
    return refused(added.code, added.documentId);
  }
  revalidatePath("/expenses");
  revalidatePath(`/expenses/${documentId}`);
  return { ok: true };
}
