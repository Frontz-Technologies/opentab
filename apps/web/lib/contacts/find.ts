import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
import { canonicalTaxId, isoCountry } from "./tax-id";
import { VAT_SCHEME } from "./tax-fields";

const ci = contactIdentifiers;

/**
 * Ids of the contacts of one organisation with this tax ID, oldest first.
 * Number and country must both match. A missing country, on either side,
 * matches only when exactly one contact has the number.
 */
export async function contactIdsByTaxId(
  db: Db,
  orgId: string,
  rawTaxId: string,
  orgCountry: string | null | undefined,
  country?: string | null,
): Promise<string[]> {
  const taxId = canonicalTaxId(rawTaxId, country, orgCountry);
  if (!taxId) return [];
  const rows = await db
    .select({
      id: contacts.id,
      country: sql<
        string | null
      >`upper(coalesce(${ci.countryCode}, ${contacts.countryCode}))`,
    })
    .from(ci)
    .innerJoin(
      contacts,
      and(eq(contacts.orgId, ci.orgId), eq(contacts.id, ci.contactId)),
    )
    .where(
      and(
        eq(ci.orgId, orgId),
        eq(ci.scheme, VAT_SCHEME),
        eq(ci.value, taxId.number),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  const only = rows.length === 1;
  return rows
    .filter((r) =>
      taxId.country
        ? isoCountry(r.country) === taxId.country ||
          (isoCountry(r.country) === null && only)
        : only,
    )
    .map((r) => r.id);
}

/**
 * Makes the rest of this transaction the only one working on this tax ID in
 * this organisation, then returns the oldest contact that has it. A second
 * caller waits here and finds what the first one made, so a caller that makes
 * a contact when this returns nothing never makes a second one.
 */
export async function lockedContactIdByTaxId(
  db: Db,
  orgId: string,
  rawTaxId: string,
  orgCountry: string | null | undefined,
  country?: string | null,
): Promise<string | undefined> {
  const ids = await lockedContactIdsByTaxId(
    db,
    orgId,
    rawTaxId,
    orgCountry,
    country,
  );
  return ids[0];
}

/** `lockedContactIdByTaxId` with every contact that has the tax ID, oldest first. */
export async function lockedContactIdsByTaxId(
  db: Db,
  orgId: string,
  rawTaxId: string,
  orgCountry: string | null | undefined,
  country?: string | null,
): Promise<string[]> {
  await lockTaxId(db, orgId, rawTaxId, orgCountry);
  return contactIdsByTaxId(db, orgId, rawTaxId, orgCountry, country);
}

async function lockTaxId(
  db: Db,
  orgId: string,
  rawTaxId: string,
  orgCountry: string | null | undefined,
): Promise<void> {
  const taxId = canonicalTaxId(rawTaxId, null, orgCountry);
  if (!taxId) return;
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${orgId}:vat:${taxId.number}`}, 0))`,
  );
}

/** The oldest of these contacts that is a supplier. */
export async function oldestSupplier(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return undefined;
  const [row] = await db
    .select({ id: contacts.id, displayName: contacts.displayName })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        inArray(contacts.id, ids),
        inArray(contacts.type, ["supplier", "both"]),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id))
    .limit(1);
  return row;
}
