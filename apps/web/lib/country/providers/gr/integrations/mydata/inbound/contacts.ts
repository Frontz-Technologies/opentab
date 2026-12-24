// Client contact for an issued document: matched by VAT number in one org. A
// missing contact is created once under a key so repeats share the row.

import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { contacts, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  addContactTaxFields,
  contactIdsByTaxId,
  contactTaxFields,
} from "@/lib/contacts";
import { normalizeTaxId } from "@/lib/documents";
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
  const [row] = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      vatNumber: contactTaxFields.vatNumber,
    })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
    );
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
 * Oldest contact of the organisation with the same normalised VAT number.
 * Countries must match when both sides state one: same digits in two countries
 * are two different taxpayers.
 */
async function findByVat(
  orgId: string,
  party: ParsedParty,
): Promise<ClientContact | undefined> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const taxId = normalizeTaxId(party.vatNumber, org?.countryCode);
  if (!taxId) return undefined;
  const ids = await contactIdsByTaxId(
    db,
    orgId,
    party.vatNumber,
    org?.countryCode,
  );
  if (ids.length === 0) return undefined;
  const [row] = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      vatNumber: contactTaxFields.vatNumber,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        inArray(contacts.id, ids),
        or(
          isNull(contacts.countryCode),
          eq(contacts.countryCode, party.country),
        ),
      ),
    )
    .orderBy(asc(contacts.createdAt))
    .limit(1);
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
  const key = sha256(
    `${orgId}\nmydata-contact\n${party.country}\n${party.vatNumber}`,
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
