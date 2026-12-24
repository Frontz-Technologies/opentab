// Client contact for an issued document: matched by VAT number in one org. A
// missing contact is created once under a key so repeats share the row.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { contacts, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  addContactTaxFields,
  canonicalTaxId,
  contactIdsByTaxId,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import type { ParsedParty } from "@opentab/country-gr/mydata";

export interface ClientContact {
  id: string;
  displayName: string;
  vatNumber: string | null;
}

const RETAIL_NAME = "Retail customers";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

async function byKey(
  orgId: string,
  key: string,
): Promise<ClientContact | undefined> {
  const [row] = await selectContactsWithVat(db, {
    id: contacts.id,
    displayName: contacts.displayName,
  })
    .where(
      and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
    )
    .then((rows) => rows.map(withVatNumber));
  return row;
}

/** Inserts once per key; a repeat or a lost race returns the existing row. */
async function createOnce(
  orgId: string,
  key: string,
  values: Partial<typeof contacts.$inferInsert> & { displayName: string },
  vatNumber?: string,
): Promise<ClientContact> {
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(contacts)
      .values({ orgId, type: "client", importIdempotencyKey: key, ...values })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    if (created) {
      await addContactTaxFields(
        tx,
        orgId,
        created.id,
        { vatNumber },
        values.countryCode,
      );
    }
  });
  const row = await byKey(orgId, key);
  if (!row) throw new Error("Contact insert returned no row");
  return row;
}

/**
 * Oldest contact of the organisation with the same number and country: the
 * same digits in two countries are two different taxpayers.
 */
async function findByVat(
  orgId: string,
  party: ParsedParty,
): Promise<ClientContact | undefined> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const [id] = await contactIdsByTaxId(
    db,
    orgId,
    party.vatNumber,
    org?.countryCode,
    party.country,
  );
  if (!id) return undefined;
  const [row] = await selectContactsWithVat(db, {
    id: contacts.id,
    displayName: contacts.displayName,
  })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, id)))
    .then((rows) => rows.map(withVatNumber));
  return row;
}

/**
 * Client for an issued document. A retail receipt has no party and uses one
 * placeholder contact per org. Existing contacts are returned as is.
 */
export async function clientContactFor(
  orgId: string,
  party: ParsedParty | undefined,
  name: string | null,
): Promise<ClientContact> {
  if (!party?.vatNumber) {
    const key = sha256(`${orgId}\nmydata-contact\nretail`);
    return (
      (await byKey(orgId, key)) ??
      createOnce(orgId, key, { displayName: RETAIL_NAME })
    );
  }
  const existing = await findByVat(orgId, party);
  if (existing) return existing;
  const taxId = canonicalTaxId(party.vatNumber, party.country, null);
  const key = sha256(
    `${orgId}\nmydata-contact\n${taxId?.country}\n${taxId?.number}`,
  );
  return (
    (await byKey(orgId, key)) ??
    createOnce(
      orgId,
      key,
      {
        displayName: (name ?? `VAT ${party.vatNumber}`).slice(0, 255),
        company: name?.slice(0, 255) ?? null,
        countryCode: party.country,
      },
      party.vatNumber.slice(0, 50),
    )
  );
}
