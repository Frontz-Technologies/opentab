import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { lockPeriods } from "./period";
import {
  contactIdentifiers,
  contacts,
  documents,
  organisations,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { canonicalTaxId } from "@/lib/contacts/client";
import { DIRECTION, type Kind } from "./kinds";

type Own = Pick<
  typeof documents.$inferInsert,
  | "contactId"
  | "counterpartyName"
  | "counterpartyTaxId"
  | "counterpartyCountry"
  | "counterpartyDetails"
>;

/**
 * Frozen, so renaming or moving the contact later never changes an issued
 * document. A draft follows the contact until it is issued.
 */
export async function frozenCounterparty(
  db: Db,
  orgId: string,
  own: Own,
): Promise<Own> {
  if (!own.contactId) return {};
  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, own.contactId)));
  if (!contact) return {};
  const ids = await db
    .select()
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contact.id),
        inArray(contactIdentifiers.scheme, ["vat", "tin"]),
      ),
    );
  const id = ids.find((i) => i.scheme === "vat") ?? ids[0];
  const address = Object.fromEntries(
    (
      [
        ["addressLine1", contact.addressLine1],
        ["addressLine2", contact.addressLine2],
        ["city", contact.city],
        ["postalCode", contact.postalCode],
        ["region", contact.region],
      ] as const
    ).filter(([, v]) => v),
  );
  return {
    counterpartyName: own.counterpartyName ?? contact.displayName,
    counterpartyTaxId: own.counterpartyTaxId ?? id?.value ?? null,
    counterpartyCountry:
      own.counterpartyCountry ??
      id?.countryCode ??
      contact.countryCode?.toUpperCase() ??
      null,
    counterpartyDetails:
      own.counterpartyDetails ??
      (Object.keys(address).length > 0 ? address : null),
  };
}

/**
 * What issuing the document now would freeze as its counterparty values: the
 * ones it states, completed from the contact. Null where neither has a value.
 */
export async function counterpartyPreview(
  db: Db,
  orgId: string,
  doc: Own,
): Promise<{
  counterpartyTaxId: string | null;
  counterpartyCountry: string | null;
  counterpartyDetails: Record<string, string> | null;
}> {
  const f = await frozenCounterparty(db, orgId, doc);
  return {
    counterpartyTaxId: f.counterpartyTaxId ?? null,
    counterpartyCountry: f.counterpartyCountry ?? null,
    counterpartyDetails: (f.counterpartyDetails ?? null) as Record<
      string,
      string
    > | null,
  };
}

/** The organisation's own country, which decides how a bare tax ID is read. */
async function orgCountryOf(db: Db, orgId: string): Promise<string | null> {
  const [org] = await db
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.country ?? null;
}

/** The country of the contact, as the organisation holds it. */
async function contactCountryOf(
  db: Db,
  orgId: string,
  contactId: string,
): Promise<string | null> {
  const [contact] = await db
    .select({ country: contacts.countryCode })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));
  return contact?.country?.toUpperCase() ?? null;
}

/**
 * A country the document states wins over the contact's, which wins over the
 * organisation's guess. Unreadable text stays as typed.
 */
export function canonicalCounterparty<
  T extends Pick<Own, "counterpartyTaxId" | "counterpartyCountry">,
>(input: T, orgCountry: string | null, contactCountry?: string | null): T {
  const raw = input.counterpartyTaxId;
  if (typeof raw !== "string") return { ...input };
  const id = canonicalTaxId(
    raw,
    input.counterpartyCountry ?? contactCountry,
    orgCountry,
  );
  if (!id) return { ...input };
  return {
    ...input,
    counterpartyTaxId: id.number,
    counterpartyCountry: id.country ?? input.counterpartyCountry,
  };
}

/** `canonicalCounterparty` with the organisation's and the contact's country read only when they decide something. */
export async function canonicalParty<
  T extends Pick<Own, "counterpartyTaxId" | "counterpartyCountry"> & {
    contactId?: string | null;
  },
>(db: Db, orgId: string, input: T): Promise<T> {
  if (typeof input.counterpartyTaxId !== "string") return input;
  const contactCountry =
    !input.counterpartyCountry && input.contactId
      ? await contactCountryOf(db, orgId, input.contactId)
      : null;
  return canonicalCounterparty(
    input,
    await orgCountryOf(db, orgId),
    contactCountry,
  );
}

/** Purchase documents state the supplier's country: the contact's, unless the document states another. A blank ("" or spaces) is not stated. */
export async function withContactCountry<
  T extends Pick<Own, "contactId" | "counterpartyCountry">,
>(db: Db, orgId: string, kind: Kind, input: T): Promise<T> {
  if (DIRECTION[kind] !== "purchase") return input;
  const blank =
    typeof input.counterpartyCountry === "string" &&
    !input.counterpartyCountry.trim();
  const own = blank ? { ...input, counterpartyCountry: null } : input;
  if (!own.contactId || own.counterpartyCountry) return own;
  const country = await contactCountryOf(db, orgId, own.contactId);
  return country ? { ...own, counterpartyCountry: country } : own;
}

/** The name and address of the supplier a bill leaves, unless the call states them. */
function leftBehind(
  sent: Pick<Own, "counterpartyName" | "counterpartyDetails">,
): Pick<Own, "counterpartyName" | "counterpartyDetails"> {
  return {
    ...(sent.counterpartyName === undefined ? { counterpartyName: null } : {}),
    ...(sent.counterpartyDetails === undefined
      ? { counterpartyDetails: null }
      : {}),
  };
}

/**
 * A new tax ID ends the stored country. A purchase moved to another supplier
 * also ends the stored tax ID, name and address, unless the call states them:
 * they were the old supplier's.
 */
export async function counterpartyChanges(
  db: Db,
  orgId: string,
  doc: Document,
  sent: Pick<
    Own,
    | "contactId"
    | "counterpartyTaxId"
    | "counterpartyCountry"
    | "counterpartyName"
    | "counterpartyDetails"
  >,
): Promise<
  Pick<Own, "counterpartyTaxId" | "counterpartyCountry"> &
    Partial<Pick<Own, "counterpartyName" | "counterpartyDetails">>
> {
  const kind = doc.kind as Kind;
  const purchase = DIRECTION[kind] === "purchase";
  const taxSent = sent.counterpartyTaxId !== undefined;
  const countrySent = sent.counterpartyCountry !== undefined;
  const contactId =
    sent.contactId !== undefined ? sent.contactId : doc.contactId;
  // Only a change from one supplier to another leaves the stated values behind.
  const moved = purchase && !!doc.contactId && contactId !== doc.contactId;
  // What `get` shows goes back unchanged: a value equal to the stored one is not read again.
  const asked = (key: "counterpartyTaxId" | "counterpartyCountry") =>
    sent[key] !== undefined && sent[key] !== doc[key];
  const linked =
    purchase &&
    sent.contactId !== undefined &&
    sent.contactId !== doc.contactId;
  if (!asked("counterpartyTaxId") && !asked("counterpartyCountry") && !linked) {
    return {};
  }
  const own = await withContactCountry(db, orgId, kind, {
    contactId,
    counterpartyCountry: countrySent
      ? sent.counterpartyCountry
      : taxSent || moved || !purchase
        ? null
        : doc.counterpartyCountry,
  });
  const { counterpartyTaxId, counterpartyCountry } = await canonicalParty(
    db,
    orgId,
    {
      counterpartyTaxId: taxSent
        ? sent.counterpartyTaxId
        : moved
          ? null
          : doc.counterpartyTaxId,
      counterpartyCountry: own.counterpartyCountry ?? null,
      contactId,
    },
  );
  return {
    counterpartyTaxId,
    counterpartyCountry,
    ...(moved && contactId ? leftBehind(sent) : {}),
  };
}

/**
 * Not blocked by a closed period: a country is no amount. Documents are locked
 * in id order and move their version.
 */
export async function refreshCounterpartyCountry(
  db: Db,
  input: {
    orgId: string;
    contactId: string;
    oldCountry: string | null;
    newCountry: string | null;
  },
): Promise<number> {
  const { orgId, contactId } = input;
  const old = input.oldCountry?.toUpperCase() ?? null;
  const next = input.newCountry?.toUpperCase() ?? null;
  if (old === next) return 0;
  await lockPeriods(db, orgId, "shared");
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.contactId, contactId),
        eq(documents.direction, "purchase"),
        eq(documents.status, "booked"),
        old === null
          ? isNull(documents.counterpartyCountry)
          : eq(documents.counterpartyCountry, old),
      ),
    )
    .orderBy(asc(documents.id))
    .for("update");
  if (rows.length === 0) return 0;
  await db
    .update(documents)
    .set({
      counterpartyCountry: next,
      updatedAt: sql`greatest(now(), ${documents.updatedAt} + interval '1 millisecond')`,
    })
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(
          documents.id,
          rows.map((r) => r.id),
        ),
      ),
    );
  return rows.length;
}
