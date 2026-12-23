import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";

const expenseCategoryEntity = defineEntity({
  name: "expense_category",
  title: "Expense category",
  description: "A category an expense is filed under.",
  singleton: false,
});

const setExpenseCategoryActive = defineCapability({
  name: "set_expense_category_active",
  entity: "expense_category",
  operation: "act",
  action: "set_active",
  target: "record",
  effect: "write",
  title: "Turn expense category on or off",
  description: "Sets a category on (true) or off (false).",
  input: z.object({ id: z.uuid(), active: z.boolean() }),
  output: z.object({ id: z.uuid(), active: z.boolean() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  revalidate: () => ["/expenses/categories"],
  handler: async (ctx, { id, active }) => {
    // The caller sends the wanted state, so a repeated call changes nothing.
    const [updated] = await ctx.db
      .update(expenseCategories)
      .set({ active, updatedAt: ctx.now() })
      .where(
        and(
          eq(expenseCategories.id, id),
          eq(expenseCategories.orgId, ctx.principal.orgId),
        ),
      )
      .returning({
        id: expenseCategories.id,
        active: expenseCategories.active,
      });
    if (!updated) throw new CapabilityError("not_found", "Category not found");
    return updated;
  },
});

const deleteExpenseCategory = defineCapability({
  name: "delete_expense_category",
  entity: "expense_category",
  operation: "delete",
  effect: "write",
  title: "Delete expense category",
  description: "Deletes a category for good.",
  input: z.object({ id: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  // A hard delete cannot be undone, so it stays on the web.
  risk: "R3",
  permission: "books.write",
  surfaces: ["web"],
  revalidate: () => ["/expenses/categories"],
  handler: async (ctx, { id }) => {
    const mine = and(
      eq(expenseCategories.id, id),
      eq(expenseCategories.orgId, ctx.principal.orgId),
    );
    const [row] = await ctx.db
      .select({ isDefault: expenseCategories.isDefault })
      .from(expenseCategories)
      .where(mine);
    if (!row) throw new CapabilityError("not_found", "Category not found");
    // A default category is the fallback of its group: deleting it would leave
    // the group with none, which the new-expense form cannot recover from.
    if (row.isDefault) {
      throw new CapabilityError(
        "invalid_state",
        "Default categories can't be deleted. Turn the category off instead to keep the fallback for its group.",
        { nextActions: ["set_expense_category_active"] },
      );
    }
    const [deleted] = await ctx.db
      .delete(expenseCategories)
      .where(mine)
      .returning({ id: expenseCategories.id });
    return deleted;
  },
});

export const expenseCategoryArea = {
  entities: [expenseCategoryEntity],
  capabilities: [setExpenseCategoryActive, deleteExpenseCategory],
};
