// Client contact for an issued document: matched by VAT number in one org. A
// missing contact is created once under a key so repeats share the row.

import { createHash } from "node:crypto";
import { and, eq, type SQL } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  addContactTaxFields,
  taxIdKey,
  contactIdsByTaxId,
  lockedContactIdByTaxId,
  organisationCountry,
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

/** One contact of the organisation, as the sync needs it. */
async function readOne(
  orgId: string,
  orgCountry: string | null,
  where: SQL,
): Promise<ClientContact | undefined> {
  const [row] = await selectContactsWithVat(db, orgCountry, {
    id: contacts.id,
    displayName: contacts.displayName,
  })
    .where(and(eq(contacts.orgId, orgId), where))
    .then((rows) => rows.map(withVatNumber));
  return row;
}

/**
 * Inserts once per key; a repeat or a lost race returns the existing row. A
 * contact that another writer made for the same tax ID meanwhile (a quick
 * create has no key) is the one returned.
 */
async function createOnce(
  orgId: string,
  key: string,
  values: Partial<typeof contacts.$inferInsert> & { displayName: string },
  orgCountry: string | null,
  vatNumber?: string,
): Promise<ClientContact> {
  const sameTaxId = await db.transaction(async (tx) => {
    if (vatNumber) {
      const id = await lockedContactIdByTaxId(
        tx,
        orgId,
        vatNumber,
        orgCountry,
        values.countryCode,
      );
      if (id) return id;
    }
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
  const row = await readOne(
    orgId,
    orgCountry,
    sameTaxId
      ? eq(contacts.id, sameTaxId)
      : eq(contacts.importIdempotencyKey, key),
  );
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
  orgCountry: string | null,
): Promise<ClientContact | undefined> {
  const [id] = await contactIdsByTaxId(
    db,
    orgId,
    party.vatNumber,
    orgCountry,
    party.country,
  );
  return id ? readOne(orgId, orgCountry, eq(contacts.id, id)) : undefined;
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
  const orgCountry = await organisationCountry(db, orgId);
  const byKey = (key: string) =>
    readOne(orgId, orgCountry, eq(contacts.importIdempotencyKey, key));
  if (!party?.vatNumber) {
    const key = sha256(`${orgId}\nmydata-contact\nretail`);
    return (
      (await byKey(key)) ??
      createOnce(orgId, key, { displayName: RETAIL_NAME }, orgCountry)
    );
  }
  const existing = await findByVat(orgId, party, orgCountry);
  if (existing) return existing;
  const key = sha256(
    `${orgId}\nmydata-contact\n${taxIdKey(party.vatNumber, party.country)}`,
  );
  return (
    (await byKey(key)) ??
    createOnce(
      orgId,
      key,
      {
        displayName: (name ?? `VAT ${party.vatNumber}`).slice(0, 255),
        company: name?.slice(0, 255) ?? null,
        countryCode: party.country,
      },
      orgCountry,
      party.vatNumber.slice(0, 50),
    )
  );
}
