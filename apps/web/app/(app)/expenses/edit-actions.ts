"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { expenses } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { assertExpenseCategoryInOrg } from "@/lib/security";
import {
  addFileToExpense,
  removeFileFromExpense,
  lockExpense,
  MAX_RECEIPT_BYTES,
} from "@/lib/expenses";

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
  | "failed";

export type ExpenseFileResult =
  | { success: true }
  | {
      success: false;
      error: ExpenseFileError;
      /** With `usedElsewhere`: the expense of the caller's org that holds the file. */
      expenseId?: string;
    };

const uuid = z.string().uuid();

function refresh(expenseId: string) {
  revalidatePath(`/expenses/${expenseId}`);
  revalidatePath("/documents");
  revalidatePath("/expenses");
}

/** The org id of a user who may change expenses, or null for an accountant. */
async function writerOrgId(): Promise<string | null> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  return session.role === "accountant" ? null : session.org.id;
}

/** Adds the file in the form field `file` to an expense of the caller's org. */
export async function addExpenseFile(
  expenseId: string,
  formData: FormData,
): Promise<ExpenseFileResult> {
  const orgId = await writerOrgId();
  if (!orgId) return { success: false, error: "forbidden" };
  if (!uuid.safeParse(expenseId).success) {
    return { success: false, error: "notFound" };
  }
  const file = formData.get("file");
  if (!(file instanceof File)) return { success: false, error: "empty" };
  // Refuse before the bytes are read into memory.
  if (file.size > MAX_RECEIPT_BYTES) {
    return { success: false, error: "tooLarge" };
  }

  const result = await addFileToExpense(orgId, expenseId, {
    bytes: Buffer.from(await file.arrayBuffer()),
    name: file.name,
  });
  if (result.kind === "refused") {
    return {
      success: false,
      error: result.code,
      ...(result.expenseId && { expenseId: result.expenseId }),
    };
  }
  refresh(expenseId);
  return { success: true };
}

/**
 * Sets the category of an expense of the caller's org, for the To do row
 * "missing category". Changes nothing else.
 */
export async function setExpenseCategory(
  expenseId: string,
  categoryId: string,
): Promise<
  { success: true } | { success: false; error: "forbidden" | "notFound" }
> {
  const orgId = await writerOrgId();
  if (!orgId) return { success: false, error: "forbidden" };
  if (
    !uuid.safeParse(expenseId).success ||
    !uuid.safeParse(categoryId).success
  ) {
    return { success: false, error: "notFound" };
  }
  try {
    await assertExpenseCategoryInOrg(db, categoryId, orgId);
  } catch {
    return { success: false, error: "notFound" };
  }
  const saved = await db.transaction(async (tx) => {
    if (!(await lockExpense(tx, orgId, expenseId))) return false;
    await tx
      .update(expenses)
      .set({ categoryId, updatedAt: new Date() })
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
    return true;
  });
  if (!saved) return { success: false, error: "notFound" };
  refresh(expenseId);
  revalidatePath("/reports");
  revalidatePath("/dashboard");
  return { success: true };
}

/** Removes one file from an expense of the caller's org. */
export async function removeExpenseFile(
  expenseId: string,
  attachmentId: string,
): Promise<ExpenseFileResult> {
  const orgId = await writerOrgId();
  if (!orgId) return { success: false, error: "forbidden" };
  if (
    !uuid.safeParse(expenseId).success ||
    !uuid.safeParse(attachmentId).success
  ) {
    return { success: false, error: "notFound" };
  }
  const removed = await removeFileFromExpense(orgId, expenseId, attachmentId);
  if (!removed) return { success: false, error: "notFound" };
  refresh(expenseId);
  return { success: true };
}
