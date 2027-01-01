// The one maker of contacts for the parties a source names, matched by tax ID.

import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { contacts } from "@opentab/db/schema";
import { contactIdsByTaxId, lockedContactIdByTaxId } from "./find";
import { addContactTaxFields } from "./save";
import { taxIdKey } from "./tax-id";
import { organisationCountry } from "./tax-fields";

/** A party a source names with a tax ID. */
export interface SourceParty {
  taxId: string;
  country?: string | null;
  name: string | null;
}

const UNNAMED_CLIENT = "Retail customers";

/** Web Crypto: screens import this module's index, so no `node:crypto`. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function oldestSupplier(db: Db, orgId: string, ids: string[]) {
  const [row] = await db
    .select({ id: contacts.id })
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
  return row?.id;
}

/**
 * The contact with the party's tax ID (for a supplier, one that is a supplier
 * first), else a new one, made once. Null is the one client of sales that name
 * nobody. Takes the tax-ID lock, held until the caller's transaction ends.
 */
export async function sourceContactId(
  db: Db,
  orgId: string,
  type: "client" | "supplier",
  party: SourceParty | null,
): Promise<string> {
  return db.transaction(async (tx) => {
    const orgCountry = await organisationCountry(tx, orgId);
    if (party) {
      const { taxId, country } = party;
      const found = await lockedContactIdByTaxId(
        tx,
        orgId,
        taxId,
        orgCountry,
        country,
      );
      if (found) {
        if (type === "client") return found;
        const ids = await contactIdsByTaxId(
          tx,
          orgId,
          taxId,
          orgCountry,
          country,
        );
        return (await oldestSupplier(tx, orgId, ids)) ?? found;
      }
    }
    const named = party ? taxIdKey(party.taxId, party.country) : "retail";
    const key = await sha256(`${orgId}\nsource-contact\n${named}`);
    const name = party?.name?.slice(0, 255);
    const [made] = await tx
      .insert(contacts)
      .values({
        orgId,
        type,
        displayName: party
          ? (name ?? `VAT ${party.taxId}`.slice(0, 255))
          : UNNAMED_CLIENT,
        company: name ?? null,
        countryCode: party?.country,
        importIdempotencyKey: key,
      })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    if (made) {
      if (party) {
        await addContactTaxFields(
          tx,
          orgId,
          made.id,
          { vatNumber: party.taxId.slice(0, 50) },
          party.country,
        );
      }
      return made.id;
    }
    const [kept] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
      );
    if (!kept) throw new Error("Contact insert returned no row");
    return kept.id;
  });
}
