import type { Db } from "@opentab/db";
import { contacts } from "@opentab/db/schema";
import { addContactTaxFields, type TaxFields } from "@/lib/contacts";

/** Inserts a contact and its tax identifier rows, the way the app saves them. */
export async function insertContact(
  db: Db,
  values: typeof contacts.$inferInsert,
  tax: TaxFields = {},
  orgCountry = "GR",
) {
  const [row] = await db.insert(contacts).values(values).returning();
  await addContactTaxFields(
    db,
    row.orgId,
    row.id,
    tax,
    row.countryCode ?? orgCountry,
  );
  return row;
}
