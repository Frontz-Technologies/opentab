// The one maker of contacts for the parties a source names, matched by tax ID.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { contacts } from "@opentab/db/schema";
import { lockedContactIdsByTaxId, oldestSupplier } from "./find";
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

/**
 * The contact with the party's tax ID (a supplier one first), else a new one; null is the one
 * client of sales that name nobody. Holds the tax-ID lock until the transaction ends.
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
      const ids = await lockedContactIdsByTaxId(
        tx,
        orgId,
        taxId,
        orgCountry,
        country,
      );
      if (ids.length > 0) {
        if (type === "client") return ids[0];
        return (await oldestSupplier(tx, orgId, ids))?.id ?? ids[0];
      }
    }
    const named = party ? taxIdKey(party.taxId, party.country) : "retail";
    const key = createHash("sha256")
      .update(`${orgId}\nsource-contact\n${named}`)
      .digest("hex");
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
