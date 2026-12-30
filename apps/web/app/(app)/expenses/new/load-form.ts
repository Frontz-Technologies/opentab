import { and, asc, eq } from "drizzle-orm";
import { contacts, expenseCategories, expenseGroups } from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { getCountryProvider } from "@/lib/country";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { inOrg } from "@/lib/tenancy";

/** What the expense form offers to choose from, new or edit. */
export async function loadFormLists(
  org: { id: string; countryCode: string | null; defaultCurrency: string },
  userId: string,
) {
  await ensureCategoriesSeeded(org.id, org.countryCode);
  const { suppliers, groups, categories } = await inOrg(
    { orgId: org.id, userId },
    async (db) => {
      const suppliers = await selectContactsWithVat(db, org.countryCode)
        .where(eq(contacts.orgId, org.id))
        .orderBy(contacts.displayName)
        .then((rows) => rows.map(withVatNumber));
      const groups = await db
        .select()
        .from(expenseGroups)
        .where(eq(expenseGroups.active, true))
        .orderBy(asc(expenseGroups.sortOrder));
      const categories = await db
        .select()
        .from(expenseCategories)
        .where(
          and(
            eq(expenseCategories.orgId, org.id),
            eq(expenseCategories.active, true),
          ),
        )
        .orderBy(asc(expenseCategories.sortOrder));
      return { suppliers, groups, categories };
    },
  );
  const provider = getCountryProvider(org.countryCode ?? null);
  return {
    contacts: suppliers,
    groups,
    categories,
    baseCurrency: org.defaultCurrency,
    defaultTaxRate: String(provider.getDefaultVatRate()),
    orgCountryCode: org.countryCode,
  };
}
