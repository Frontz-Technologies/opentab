import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";
import {
  contactFor,
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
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
      .values(
        testOrg({ name: "A", slug: "t-sales-contact-for", countryCode: "GR" }),
      )
      .returning();
    orgId = org.id;
    const [other] = await db
      .insert(organisations)
      .values(
        testOrg({
          name: "B",
          slug: "t-sales-contact-for-b",
          countryCode: "GR",
        }),
      )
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

  it("makes a new contact when the saved one under the key was renamed and its tax ID changed", async () => {
    const index = await loadContactIndex(db, orgId);
    const first = ok(
      await contactFor(
        db,
        index,
        orgId,
        { name: "Renamed Co", taxId: "EL111222333" },
        true,
      ),
    );
    await db
      .update(contacts)
      .set({ displayName: "Totally Other SA" })
      .where(eq(contacts.id, first.id));
    await db
      .update(contactIdentifiers)
      .set({ value: "555666777" })
      .where(
        and(
          eq(contactIdentifiers.orgId, orgId),
          eq(contactIdentifiers.contactId, first.id),
        ),
      );
    const fresh = await loadContactIndex(db, orgId);
    const second = ok(
      await contactFor(
        db,
        fresh,
        orgId,
        { name: "Renamed Co", taxId: "EL111222333" },
        true,
      ),
    );
    expect(second.id).not.toBe(first.id);
    const renamed = await db
      .select({ name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.id, second.id));
    expect(renamed.map((c) => c.name)).toEqual(["Renamed Co"]);
    const rows = await db
      .select()
      .from(contactIdentifiers)
      .where(
        and(
          eq(contactIdentifiers.orgId, orgId),
          eq(contactIdentifiers.contactId, second.id),
        ),
      );
    expect(rows.map((r) => r.value)).toContain("111222333");
    const other = await db
      .select()
      .from(contactIdentifiers)
      .where(
        and(
          eq(contactIdentifiers.orgId, orgId),
          eq(contactIdentifiers.contactId, first.id),
        ),
      );
    expect(other.map((r) => r.value)).toEqual(["555666777"]);
  });

  it("makes a new contact when the saved one under the key was renamed and had no tax ID", async () => {
    const index = await loadContactIndex(db, orgId);
    const first = ok(
      await contactFor(db, index, orgId, { name: "Plain" }, true),
    );
    await db
      .update(contacts)
      .set({ displayName: "Other" })
      .where(eq(contacts.id, first.id));
    const fresh = await loadContactIndex(db, orgId);
    const second = ok(
      await contactFor(db, fresh, orgId, { name: "Plain" }, true),
    );
    expect(second.id).not.toBe(first.id);
    expect(await namesOf(orgId)).toContain("Plain");
    expect(await namesOf(orgId)).toContain("Other");
  });

  it("gives the same contact to two calls on the same stale index", async () => {
    const index = await loadContactIndex(db, orgId);
    const client = { name: "Twin Import Ltd", taxId: "EL777888999" };
    const first = ok(await contactFor(db, index, orgId, client, true));
    const second = ok(await contactFor(db, index, orgId, client, true));
    expect(second.id).toBe(first.id);
    expect(
      (
        await db.select().from(contacts).where(eq(contacts.orgId, orgId))
      ).filter((c) => c.displayName === "Twin Import Ltd"),
    ).toHaveLength(1);
  });

  it("refuses a row whose name the file uses with different tax IDs, without creating", async () => {
    const index = await loadContactIndex(db, orgId);
    const before = (await namesOf(orgId)).length;
    noteSeveralTaxIds(index, [
      { name: "Split Ltd", taxId: "EL198765432" },
      { name: "SPLIT LTD", taxId: "EL912345678" },
    ]);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Split Ltd", taxId: "EL198765432" },
      true,
    );
    expect(result).toEqual({ refused: "taxIdsInFile", names: [] });
    expect((await namesOf(orgId)).length).toBe(before);
  });

  it("finds a saved contact through its tin identifier row", async () => {
    const [saved] = await db
      .insert(contacts)
      .values({
        orgId,
        displayName: "Tin Saved",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(contactIdentifiers).values({
      orgId,
      contactId: saved.id,
      scheme: "tin",
      value: "099888777",
      countryCode: "GR",
    });
    const index = await loadContactIndex(db, orgId);
    const result = await contactFor(
      db,
      index,
      orgId,
      { name: "Other Name", taxId: "EL099888777" },
      true,
    );
    expect(result).toEqual({ id: saved.id });
  });

  it("stores different import keys for two new clients of one name key and tax IDs", async () => {
    const index = await loadContactIndex(db, orgId);
    const first = ok(
      await contactFor(
        db,
        index,
        orgId,
        { name: "Twin Key Co", taxId: "EL111000111" },
        true,
      ),
    );
    const second = ok(
      await contactFor(
        db,
        index,
        orgId,
        { name: "TWIN KEY CO", taxId: "EL222000222" },
        true,
      ),
    );
    expect(second.id).not.toBe(first.id);
    const rows = await db
      .select({ key: contacts.importIdempotencyKey })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          inArray(contacts.id, [first.id, second.id]),
        ),
      );
    const keys = rows.map((r) => r.key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBeNull();
    expect(keys[1]).not.toBeNull();
    expect(keys[0]).not.toBe(keys[1]);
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
