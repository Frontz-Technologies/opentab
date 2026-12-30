import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";
import {
  contactFor,
  indexContact,
  loadContactIndex,
} from "@/lib/import/sales/contacts";

let teardown: () => Promise<void>;
let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let orgId: string;
let otherOrgId: string;

const namesOf = async (org: string) =>
  (
    await db
      .select({ name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.orgId, org))
  ).map((c) => c.name);

const identifiersOf = async (org: string) =>
  db.select().from(contactIdentifiers).where(eq(contactIdentifiers.orgId, org));

type Found = {
  id: string;
  added?: import("@/lib/import/sales/contacts").SavedContact;
};

/** The result of a call that must have found or made a contact. */
const ok = (r: Awaited<ReturnType<typeof contactFor>>): Found => {
  if ("refused" in r) throw new Error(`unexpected refusal: ${r.refused}`);
  return r;
};

describe("contactFor gives the saved contact, or a new one", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    const [org] = await db
      .insert(organisations)
      .values({ name: "A", slug: "t-sales-contact-for", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [other] = await db
      .insert(organisations)
      .values({
        name: "B",
        slug: "t-sales-contact-for-b",
        countryCode: "GR",
      })
      .returning();
    otherOrgId = other.id;
  });
  afterAll(async () => {
    await teardown();
  });

  it("makes one contact with its bare tax number when the name is unknown", async () => {
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Alpha Ltd", taxId: "EL123456789" },
      true,
    );
    expect(result).toMatchObject({
      added: {
        displayName: "Alpha Ltd",
        type: "client",
        taxIds: [{ number: "123456789", country: "GR" }],
      },
    });
    expect(await namesOf(orgId)).toEqual(["Alpha Ltd"]);
    const rows = await identifiersOf(orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0].scheme).toBe("vat");
    expect(rows[0].value).toBe("123456789");
    expect(rows[0].contactId).toBe(ok(result).id);
  });

  it("finds the row again by its key, and by the index once the caller adds it", async () => {
    const index = await loadContactIndex(db, orgId);
    const client = { name: "Beta Ltd", taxId: "EL223456789" };
    const first = ok(await contactFor(db, index, orgId, client, true));
    const second = ok(await contactFor(db, index, orgId, client, true));
    expect(second.id).toBe(first.id);
    expect(await namesOf(orgId)).toContain("Beta Ltd");
    expect(
      (
        await db.select().from(contacts).where(eq(contacts.orgId, orgId))
      ).filter((c) => c.displayName === "Beta Ltd"),
    ).toHaveLength(1);
    indexContact(index, first.added!);
    const third = await contactFor(db, index, orgId, client, true);
    expect(third).toEqual({ id: first.id });
  });

  it("refuses an unknown name without creating when create is false", async () => {
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Gamma Ltd" },
      false,
    );
    expect(result).toEqual({ refused: "notFound", names: [] });
    expect(await namesOf(orgId)).not.toContain("Gamma Ltd");
  });

  it("refuses an unreadable tax ID and creates nothing", async () => {
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Delta Ltd", taxId: "abc" },
      true,
    );
    expect(result).toEqual({ refused: "taxIdUnreadable", names: [] });
    expect(await namesOf(orgId)).not.toContain("Delta Ltd");
  });

  it("creates the contact without an identifier row for a filler tax ID", async () => {
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Epsilon Ltd", taxId: "000000000" },
      true,
    );
    expect(result).toMatchObject({
      added: { displayName: "Epsilon Ltd", taxIds: [] },
    });
    expect(await namesOf(orgId)).toContain("Epsilon Ltd");
    expect(
      await db
        .select()
        .from(contactIdentifiers)
        .where(eq(contactIdentifiers.contactId, ok(result).id)),
    ).toHaveLength(0);
  });

  it("never returns another organisation's contact and leaves it unchanged", async () => {
    const [saved] = await db
      .insert(contacts)
      .values({
        orgId: otherOrgId,
        displayName: "Zeta Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(contactIdentifiers).values({
      orgId: otherOrgId,
      contactId: saved.id,
      scheme: "vat",
      value: "333444555",
      countryCode: "GR",
    });
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Zeta Ltd", taxId: "EL333444555" },
      true,
    );
    expect(ok(result).id).not.toBe(saved.id);
    expect(await namesOf(orgId)).toContain("Zeta Ltd");
    const others = await db
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, otherOrgId));
    expect(others).toHaveLength(1);
    expect(others[0].id).toBe(saved.id);
    expect(await identifiersOf(otherOrgId)).toHaveLength(1);
  });

  it("finds a saved contact through its identifier row although the name differs", async () => {
    const [saved] = await db
      .insert(contacts)
      .values({
        orgId,
        displayName: "Saved Name",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(contactIdentifiers).values({
      orgId,
      contactId: saved.id,
      scheme: "vat",
      value: "444555666",
      countryCode: "GR",
    });
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Different Name", taxId: "EL444555666" },
      true,
    );
    expect(result).toEqual({ id: saved.id });
  });
});
