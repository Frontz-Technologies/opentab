import { and, count, desc, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { contactTaxFieldsOf, withVatNumbers } from "./tax-fields";

/** One page of the organisation's contacts, newest first, and how many there are. */
export async function listContacts(
  db: Db,
  orgId: string,
  { limit, offset }: { limit: number; offset: number },
) {
  const rows = await db
    .select()
    .from(contacts)
    .where(eq(contacts.orgId, orgId))
    .orderBy(desc(contacts.createdAt))
    .limit(limit)
    .offset(offset);
  const [{ total }] = await db
    .select({ total: count() })
    .from(contacts)
    .where(eq(contacts.orgId, orgId));
  return { contacts: await withVatNumbers(db, orgId, rows), total };
}

/** The newest contacts, name and email only. */
export function recentContacts(db: Db, orgId: string, limit: number) {
  return db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      email: contacts.email,
    })
    .from(contacts)
    .where(eq(contacts.orgId, orgId))
    .orderBy(desc(contacts.createdAt))
    .limit(limit);
}

/** One contact with its tax identifiers; null when the organisation has none by that id. */
export async function readContact(db: Db, orgId: string, id: string) {
  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.orgId, orgId)))
    .limit(1);
  if (!contact) return null;
  const taxFields = await contactTaxFieldsOf(
    db,
    orgId,
    contact.id,
    contact.countryCode,
  );
  return { ...contact, ...taxFields };
}
