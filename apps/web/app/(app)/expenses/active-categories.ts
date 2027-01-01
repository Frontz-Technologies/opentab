import { listExpenseCategories } from "@/lib/expenses/categories";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { inOrg } from "@/lib/tenancy";

/**
 * Active categories of the org, for the "missing category" picker. A new
 * organisation has no categories until one is first needed, so seed them.
 */
export function activeCategories(orgId: string, countryCode: string) {
  return inOrg({ orgId }, async (db) => {
    await ensureCategoriesSeeded(orgId, countryCode, db);
    const rows = await listExpenseCategories(db, orgId, { activeOnly: true });
    return rows.map(({ id, name }) => ({ id, name }));
  });
}
