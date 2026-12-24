import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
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

/** The identifier rows of one contact. */
export const identifiersOf = (db: Db, orgId: string, contactId: string) =>
  db
    .select()
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contactId),
      ),
    );
