import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";
import {
  addImportedTaxFields,
  contactIdsByTaxId,
  lockedContactIdByTaxId,
  selectContactsWithVat,
  taxIdentifierRows,
  withVatNumber,
  contactTaxFieldsOf,
} from "@/lib/contacts";
import { insertContact } from "../helpers/contact-tax";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

/** Runs as the app role with one organisation set, like a request does. */
async function asApp<T>(
  orgId: string,
  fn: (tx: TestDatabase) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
    );
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx as unknown as TestDatabase);
  });
}

async function contact(
  orgId: string,
  values: Partial<typeof contacts.$inferInsert> = {},
) {
  const [row] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Acme", ...values })
    .returning();
  return row;
}

async function identifier(
  orgId: string,
  contactId: string,
  values: Partial<typeof contactIdentifiers.$inferInsert> & { value: string },
) {
  await db
    .insert(contactIdentifiers)
    .values({ orgId, contactId, scheme: "vat", ...values });
}

const read = (orgId: string, id: string, orgCountry = "GR") =>
  asApp(orgId, async (tx) => {
    const [row] = await selectContactsWithVat(tx, orgCountry)
      .where(eq(contacts.id, id))
      .then((rows) => rows.map(withVatNumber));
    return row;
  });

describe("contact tax fields", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const [a] = await db
      .insert(organisations)
      .values(testOrg({ name: "A", slug: "tax-fields-a", countryCode: "GR" }))
      .returning();
    const [b] = await db
      .insert(organisations)
      .values(testOrg({ name: "B", slug: "tax-fields-b", countryCode: "GR" }))
      .returning();
    orgA = a.id;
    orgB = b.id;
  });
  afterAll(async () => {
    await teardown();
  });

  it("shows the identifier rows of a contact", async () => {
    const c = await contact(orgA, { countryCode: "DE" });
    await identifier(orgA, c.id, {
      value: "811111111",
      countryCode: "DE",
      authority: "Office",
    });
    await identifier(orgA, c.id, { scheme: "gr:gemi", value: "000123" });
    expect((await read(orgA, c.id)).vatNumber).toBe("DE811111111");
    expect(
      await asApp(orgA, (tx) => contactTaxFieldsOf(tx, orgA, c.id, "DE")),
    ).toEqual({
      vatNumber: "DE811111111",
      taxOffice: "Office",
      arGemi: "000123",
    });
  });

  it("reads back what a new contact was saved with", async () => {
    const tax = {
      vatNumber: "EL 123456789",
      taxOffice: "Chania",
      arGemi: "000456",
    };
    const c = await asApp(orgA, (tx) =>
      insertContact(tx, { orgId: orgA, displayName: "Saved" }, tax),
    );
    expect(
      await asApp(orgA, (tx) => contactTaxFieldsOf(tx, orgA, c.id, "GR")),
    ).toEqual({ ...tax, vatNumber: "123456789" });
    expect(
      await asApp(orgB, (tx) => contactTaxFieldsOf(tx, orgB, c.id, "GR")),
    ).toEqual({ vatNumber: null, taxOffice: null, arGemi: null });
  });

  it("shows no tax ID for a contact without identifiers", async () => {
    const c = await contact(orgA, { countryCode: "GR" });
    expect((await read(orgA, c.id)).vatNumber).toBeNull();
  });

  it.each([
    // The organisation is Greek: its own country has no prefix.
    ["GR", "123456789", "123456789"],
    ["FR", "12345678901", "FR12345678901"],
    ["AT", "U12345678", "ATU12345678"],
    ["US", "123456789", "123456789"],
    [null, "123456789", "123456789"],
  ])("display of %s value %s is %s", async (country, value, shown) => {
    const c = await contact(orgA, { countryCode: country });
    await identifier(orgA, c.id, { value, countryCode: country });
    expect((await read(orgA, c.id)).vatNumber).toBe(shown);
  });

  it("shows the prefix only for a country other than the organisation's", async () => {
    const [orgDe] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "DE org", slug: "tax-fields-de", countryCode: "DE" }),
      )
      .returning();
    const greek = await contact(orgDe.id, { countryCode: "GR" });
    await identifier(orgDe.id, greek.id, {
      value: "123456789",
      countryCode: "GR",
    });
    const german = await contact(orgDe.id, { countryCode: "DE" });
    await identifier(orgDe.id, german.id, {
      value: "811111111",
      countryCode: "DE",
    });
    expect((await read(orgDe.id, greek.id, "DE")).vatNumber).toBe(
      "EL123456789",
    );
    expect((await read(orgDe.id, german.id, "DE")).vatNumber).toBe("811111111");
  });

  it("shows the country of the contact when the identifier has none", async () => {
    const c = await contact(orgA, { countryCode: "CY" });
    await identifier(orgA, c.id, { value: "10259033P" });
    expect((await read(orgA, c.id)).vatNumber).toBe("CY10259033P");
  });

  it("does not see another organisation's identifiers", async () => {
    const other = await contact(orgB, { displayName: "Only B" });
    await identifier(orgB, other.id, { value: "777000222", countryCode: "GR" });
    const ids = await asApp(orgA, (tx) =>
      contactIdsByTaxId(tx, orgA, "777000222", "GR"),
    );
    expect(ids).toEqual([]);
  });

  it("filters by organisation itself, not only through row-level security", async () => {
    const other = await contact(orgB, { displayName: "B owner view" });
    await identifier(orgB, other.id, { value: "888000333", countryCode: "GR" });
    expect(await contactIdsByTaxId(db, orgA, "888000333", "GR")).toEqual([]);
  });

  describe("number and country", () => {
    it.each(["444555666", "EL444555666", "GR444555666", "el 444 555 666"])(
      "own country, written as %s, finds the contact stored bare",
      async (raw) => {
        const c = await contact(orgA, { displayName: "Own " + raw });
        await identifier(orgA, c.id, { value: "444555666", countryCode: "GR" });
        expect(await contactIdsByTaxId(db, orgA, raw, "GR")).toContain(c.id);
      },
    );

    it("the same digits in another country are another contact", async () => {
      const own = await contact(orgA, { displayName: "Own digits" });
      await identifier(orgA, own.id, { value: "222333444", countryCode: "GR" });
      const foreign = await contact(orgA, { displayName: "German" });
      await identifier(orgA, foreign.id, {
        value: "222333444",
        countryCode: "DE",
      });
      expect(await contactIdsByTaxId(db, orgA, "DE222333444", "GR")).toEqual([
        foreign.id,
      ]);
      expect(await contactIdsByTaxId(db, orgA, "EL222333444", "GR")).toEqual([
        own.id,
      ]);
      expect(
        await contactIdsByTaxId(db, orgA, "222333444", "GR", "DE"),
      ).toEqual([foreign.id]);
    });

    it("a missing country matches only when exactly one contact has the number", async () => {
      const one = await contact(orgA, { displayName: "Only one" });
      await identifier(orgA, one.id, { value: "333444555", countryCode: "DE" });
      expect(await contactIdsByTaxId(db, orgA, "333444555", "FR")).toEqual([
        one.id,
      ]);
      const two = await contact(orgA, { displayName: "Second" });
      await identifier(orgA, two.id, { value: "333444555", countryCode: "AT" });
      expect(await contactIdsByTaxId(db, orgA, "333444555", "FR")).toEqual([]);
    });

    it("two matches come oldest first", async () => {
      const first = await contact(orgA, {
        displayName: "First",
        createdAt: new Date("2026-01-01"),
      });
      const second = await contact(orgA, {
        displayName: "Second",
        createdAt: new Date("2026-02-01"),
      });
      // Written newest first: the order comes from the contacts, not the rows.
      await identifier(orgA, second.id, {
        value: "666777888",
        countryCode: "GR",
      });
      await identifier(orgA, first.id, {
        value: "666777888",
        countryCode: "GR",
      });
      expect(await contactIdsByTaxId(db, orgA, "666777888", "GR")).toEqual([
        first.id,
        second.id,
      ]);
    });

    it("stores the bare number and its country", () => {
      expect(
        taxIdentifierRows(orgA, "c", { vatNumber: "de 811111111" }, "GR"),
      ).toMatchObject([{ value: "811111111", countryCode: "DE" }]);
      expect(
        taxIdentifierRows(orgA, "c", { vatNumber: "ATU12345678" }, "GR"),
      ).toMatchObject([{ value: "U12345678", countryCode: "AT" }]);
    });
  });

  it("does not match an empty tax ID", async () => {
    await contact(orgA, { displayName: "No VAT" });
    expect(
      await asApp(orgA, (tx) => contactIdsByTaxId(tx, orgA, "", "GR")),
    ).toEqual([]);
  });

  describe("imported contacts", () => {
    it("keeps the tax ID of the first of two rows with one key, in its own organisation only", async () => {
      const key = "imp-key-1";
      const rows = [
        { importIdempotencyKey: key, __vatNumber: "EL100200300" },
        { importIdempotencyKey: key, __vatNumber: "EL900800700" },
      ];
      const c = await contact(orgA, { importIdempotencyKey: key });
      await addImportedTaxFields(db, orgA, "GR", [{ id: c.id, key }], rows);
      expect(
        (await db.select().from(contactIdentifiers)).filter(
          (r) => r.contactId === c.id,
        ),
      ).toMatchObject([{ orgId: orgA, value: "100200300", countryCode: "GR" }]);
      expect((await read(orgB, c.id))?.vatNumber ?? null).toBeNull();
    });

    it("saves nothing for a row that did not land", async () => {
      const c = await contact(orgA);
      await addImportedTaxFields(
        db,
        orgA,
        "GR",
        [],
        [{ importIdempotencyKey: "x", __vatNumber: "EL111222333" }],
      );
      expect(
        (await db.select().from(contactIdentifiers)).filter(
          (r) => r.contactId === c.id,
        ),
      ).toEqual([]);
    });
  });

  describe("locked lookup", () => {
    it("returns the oldest contact with the number, never another organisation's", async () => {
      const first = await contact(orgA, { countryCode: "GR" });
      await identifier(orgA, first.id, {
        value: "555111222",
        countryCode: "GR",
      });
      const second = await contact(orgA, { countryCode: "GR" });
      await identifier(orgA, second.id, {
        value: "555111222",
        countryCode: "GR",
      });
      const other = await contact(orgB, { countryCode: "GR" });
      await identifier(orgB, other.id, {
        value: "777111222",
        countryCode: "GR",
      });
      const find = (org: string, raw: string) =>
        db.transaction((tx) =>
          lockedContactIdByTaxId(tx as unknown as TestDatabase, org, raw, "GR"),
        );
      expect(await find(orgA, "EL555111222")).toBe(first.id);
      expect(await find(orgA, "777111222")).toBeUndefined();
      expect(await find(orgB, "777111222")).toBe(other.id);
    });
  });
});
