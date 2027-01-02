import { eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { getCountryProvider } from "@/lib/country";
import {
  ensureCategoriesSeeded,
  listExpenseCategories,
  listExpenseGroups,
} from "@/lib/expenses";
import { inOrg } from "@/lib/tenancy";

/** What the expense form offers to choose from, new or edit. */
export async function loadFormLists(
  org: { id: string; countryCode: string; defaultCurrency: string },
  userId: string,
) {
  const { suppliers, groups, categories } = await inOrg(
    { orgId: org.id, userId },
    async (db) => {
      await ensureCategoriesSeeded(org.id, org.countryCode, db);
      const suppliers = await selectContactsWithVat(db, org.countryCode)
        .where(eq(contacts.orgId, org.id))
        .orderBy(contacts.displayName)
        .then((rows) => rows.map(withVatNumber));
      const groups = await listExpenseGroups(db);
      const categories = await listExpenseCategories(db, org.id, {
        activeOnly: true,
      });
      return { suppliers, groups, categories };
    },
  );
  const provider = getCountryProvider(org.countryCode);
  return {
    contacts: suppliers,
    groups,
    categories,
    baseCurrency: org.defaultCurrency,
    defaultTaxRate: String(provider.getDefaultVatRate()),
    orgCountryCode: org.countryCode,
  };
}
