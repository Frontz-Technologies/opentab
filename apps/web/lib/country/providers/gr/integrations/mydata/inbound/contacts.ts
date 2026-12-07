// The client contact for an issued document. A contact is found by its VAT
// number inside the organisation only, and is never changed. When there is none, one is
// created once, with a key so a repeat or a parallel run finds the same row.

import { createHash } from "node:crypto";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { contacts, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { normalizeTaxId, taxIdSql } from "@/lib/documents";
import type { ParsedParty } from "./types";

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
      vatNumber: contacts.vatNumber,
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
): Promise<ClientContact> {
  const [created] = await db
    .insert(contacts)
    .values({ orgId, type: "client", importIdempotencyKey: key, ...values })
    .onConflictDoNothing()
    .returning({
      id: contacts.id,
      displayName: contacts.displayName,
      vatNumber: contacts.vatNumber,
    });
  const row = created ?? (await byKey(orgId, key));
  if (!row) throw new Error("Contact insert returned no row");
  return row;
}

/**
 * The oldest contact of the organisation with the same normalised VAT number.
 * When both the contact and the document say which country the number
 * belongs to, the countries must be equal: the same digits in two countries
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
  const [row] = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      vatNumber: contacts.vatNumber,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        sql`${taxIdSql(contacts.vatNumber, org?.countryCode)} = ${taxId}`,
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
 * The client for an issued document. `party` is the counterpart; a retail
 * receipt has none and goes to one placeholder contact per organisation.
 * An existing contact is returned as it is, whatever the user typed in it.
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
    createOnce(orgId, key, {
      displayName: (name ?? `VAT ${party.vatNumber}`).slice(0, 255),
      company: name?.slice(0, 255) ?? null,
      vatNumber: party.vatNumber.slice(0, 50),
      countryCode: party.country,
    })
  );
}
