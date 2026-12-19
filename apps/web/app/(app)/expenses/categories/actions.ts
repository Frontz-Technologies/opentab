"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { expenseCategories } from "@opentab/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";

export async function deleteCategory(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  // Default categories are the per-group fallback; deleting one would leave a
  // group with zero categories, which the new-expense form cannot recover from.
  const [cat] = await db
    .select({ isDefault: expenseCategories.isDefault })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.id, id),
        eq(expenseCategories.orgId, principal.orgId),
      ),
    )
    .limit(1);

  if (!cat) return { success: false, error: "Category not found" };
  if (cat.isDefault) {
    return {
      success: false,
      error:
        "Default categories can't be deleted. Disable instead to keep the per-group fallback intact.",
    };
  }

  await db
    .delete(expenseCategories)
    .where(
      and(
        eq(expenseCategories.id, id),
        eq(expenseCategories.orgId, principal.orgId),
      ),
    );

  revalidatePath("/expenses/categories");
  return { success: true };
}

export async function toggleCategory(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const [cat] = await db
    .select()
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.id, id),
        eq(expenseCategories.orgId, principal.orgId),
      ),
    );

  if (!cat) return { success: false, error: "Category not found" };

  await db
    .update(expenseCategories)
    .set({ active: !cat.active, updatedAt: new Date() })
    .where(
      and(
        eq(expenseCategories.id, id),
        eq(expenseCategories.orgId, principal.orgId),
      ),
    );

  revalidatePath("/expenses/categories");
  return { success: true };
}
