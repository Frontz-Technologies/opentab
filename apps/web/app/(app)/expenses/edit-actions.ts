"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import { PURCHASE_KINDS } from "@/lib/books";
import { contextForWeb, execute } from "@/lib/capabilities";
import {
  addDocumentFile,
  removeDocumentFile,
} from "@/lib/expenses/document-files";
import type { FileScope } from "@/lib/files";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { authorizeSession } from "@/lib/permissions";
import { saleErrorKey } from "@/lib/invoicing/sale-error-key";
import { inOrg } from "@/lib/tenancy";

/** Error codes the file buttons turn into translated text. */
export type ExpenseFileError =
  | "forbidden"
  | "notFound"
  | "empty"
  | "tooLarge"
  | "type"
  | "tooMany"
  | "alreadyAttached"
  | "usedElsewhere"
  | "waitsInInbox"
  | "creditNote"
  | "demoStorage"
  | "fileGone"
  | "sourceFileLocked"
  | "periodClosed"
  | "failed";

export type ExpenseFileResult =
  | { success: true }
  | {
      success: false;
      error: ExpenseFileError;
      /** With `usedElsewhere`: the expense of the caller's org that holds the file. */
      documentId?: string;
    };

const uuid = z.uuid();
const failed = (error: ExpenseFileError) => ({
  success: false as const,
  error,
});

function refresh(documentId: string) {
  revalidatePath(`/expenses/${documentId}`);
  revalidatePath("/inbox");
  revalidatePath("/expenses");
}

/** The organisation's scope of a user who may change expenses, or null. */
async function writer(): Promise<{ orgId: string; scope: FileScope } | null> {
  const session = await authorizeSession("books.write");
  if (!session) return null;
  const tenant = { orgId: session.org.id, userId: session.user.id };
  return { orgId: tenant.orgId, scope: (fn) => inOrg(tenant, fn) };
}

/** Adds the file in the form field `file` to an expense of the caller's org. */
export async function addExpenseFile(
  documentId: string,
  formData: FormData,
): Promise<ExpenseFileResult> {
  const who = await writer();
  if (!who) return failed("forbidden");
  if (!uuid.safeParse(documentId).success) return failed("notFound");
  const file = formData.get("file");
  if (!(file instanceof File)) return failed("empty");
  // Refuse before the bytes are read into memory.
  if (file.size > MAX_RECEIPT_BYTES) return failed("tooLarge");

  const result = await addDocumentFile(who.scope, who.orgId, documentId, {
    bytes: Buffer.from(await file.arrayBuffer()),
    name: file.name,
  });
  if (result.kind === "refused") {
    return {
      ...failed(result.code),
      ...(result.documentId && { documentId: result.documentId }),
    };
  }
  refresh(documentId);
  return { success: true };
}

/** Removes one file from an expense of the caller's org. */
export async function removeExpenseFile(
  documentId: string,
  fileId: string,
): Promise<ExpenseFileResult> {
  const who = await writer();
  if (!who) return failed("forbidden");
  if (!uuid.safeParse(documentId).success || !uuid.safeParse(fileId).success) {
    return failed("notFound");
  }
  const result = await who.scope((db) =>
    removeDocumentFile(db, who.orgId, documentId, fileId),
  );
  if (result !== "removed") return failed(result);
  refresh(documentId);
  return { success: true };
}

/** Which of the two expense kinds this is, or null when it is not the organisation's. */
async function kindOf(scope: FileScope, orgId: string, documentId: string) {
  const [doc] = await scope((db) =>
    db
      .select({ kind: documents.kind })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.id, documentId),
          isNull(documents.deletedAt),
          inArray(documents.kind, [...PURCHASE_KINDS]),
        ),
      ),
  );
  return (doc?.kind ?? null) as "bill" | "supplier_credit" | null;
}

/** Sets the category of an expense of the caller's org and changes nothing else. */
export async function setExpenseCategory(
  documentId: string,
  categoryId: string,
): Promise<
  | { success: true }
  | { success: false; error: "forbidden" | "notFound" | "periodClosed" }
> {
  const who = await writer();
  if (!who) return { success: false, error: "forbidden" };
  const notFound = { success: false as const, error: "notFound" as const };
  if (
    !uuid.safeParse(documentId).success ||
    !uuid.safeParse(categoryId).success
  ) {
    return notFound;
  }
  const kind = await kindOf(who.scope, who.orgId, documentId);
  if (!kind) return notFound;
  const saved = await execute(
    `update_${kind}`,
    { id: documentId, categoryId },
    await contextForWeb(),
  );
  if (!saved.ok) {
    return saleErrorKey(saved.error).key === "periodClosed"
      ? { success: false, error: "periodClosed" }
      : notFound;
  }
  refresh(documentId);
  revalidatePath("/reports");
  revalidatePath("/dashboard");
  return { success: true };
}
