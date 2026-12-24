import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, getTableColumns, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";
import {
  contactColumns,
  contactIdsByTaxId,
  taxIdentifierRows,
} from "@/lib/contacts";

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

const read = (orgId: string, id: string) =>
  asApp(orgId, async (tx) => {
    const [row] = await tx
      .select({ ...getTableColumns(contacts), ...contactColumns })
      .from(contacts)
      .where(eq(contacts.id, id));
    return row;
  });

describe("contact tax fields", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const [a] = await db
      .insert(organisations)
      .values({ name: "A", slug: "tax-fields-a", countryCode: "GR" })
      .returning();
    const [b] = await db
      .insert(organisations)
      .values({ name: "B", slug: "tax-fields-b", countryCode: "GR" })
      .returning();
    orgA = a.id;
    orgB = b.id;
  });
  afterAll(async () => {
    await teardown();
  });

  it("shows the identifier rows of a contact", async () => {
    const c = await contact(orgA, { countryCode: "DE" });
    await identifier(orgA, c.id, { value: "123456789", authority: "Office" });
    await identifier(orgA, c.id, { scheme: "gr:gemi", value: "000123" });
    const row = await read(orgA, c.id);
    expect(row.vatNumber).toBe("DE123456789");
    expect(row.taxOffice).toBe("Office");
    expect(row.arGemi).toBe("000123");
  });

  it("still shows the old columns of a contact made before", async () => {
    const c = await contact(orgA, {
      vatNumber: "EL099999999",
      taxOffice: "Old office",
      arGemi: "777",
    });
    const row = await read(orgA, c.id);
    expect(row.vatNumber).toBe("EL099999999");
    expect(row.taxOffice).toBe("Old office");
    expect(row.arGemi).toBe("777");
  });

  it("prefers the identifier when both exist", async () => {
    const c = await contact(orgA, { vatNumber: "OLD1", countryCode: "GR" });
    await identifier(orgA, c.id, { value: "123456789" });
    expect((await read(orgA, c.id)).vatNumber).toBe("EL123456789");
  });

  it.each([
    ["GR", "123456789", "EL123456789"],
    ["FR", "12345678901", "FR12345678901"],
    ["US", "123456789", "123456789"],
    [null, "123456789", "123456789"],
    ["DE", "DE123456789", "DE123456789"],
  ])("display of %s value %s is %s", async (country, value, shown) => {
    const c = await contact(orgA, { countryCode: country });
    await identifier(orgA, c.id, { value });
    expect((await read(orgA, c.id)).vatNumber).toBe(shown);
  });

  it("finds contacts by tax ID through both sources, in one organisation", async () => {
    const viaId = await contact(orgA, { displayName: "New" });
    await identifier(orgA, viaId.id, { value: "555000111" });
    const viaOld = await contact(orgA, {
      displayName: "Old",
      vatNumber: "EL 555000111",
    });
    const other = await contact(orgB, { displayName: "Other org" });
    await identifier(orgB, other.id, { value: "555000111" });
    const ids = await asApp(orgA, (tx) =>
      contactIdsByTaxId(tx, orgA, "555000111", "GR"),
    );
    expect(ids.sort()).toEqual([viaId.id, viaOld.id].sort());
  });

  it("does not see another organisation's identifiers", async () => {
    const other = await contact(orgB, { displayName: "Only B" });
    await identifier(orgB, other.id, { value: "777000222" });
    const ids = await asApp(orgA, (tx) =>
      contactIdsByTaxId(tx, orgA, "777000222", "GR"),
    );
    expect(ids).toEqual([]);
  });

  it("filters by organisation itself, not only through row-level security", async () => {
    const other = await contact(orgB, { displayName: "B owner view" });
    await identifier(orgB, other.id, { value: "888000333" });
    await db
      .update(contacts)
      .set({ vatNumber: "888000333" })
      .where(eq(contacts.id, other.id));
    expect(await contactIdsByTaxId(db, orgA, "888000333", "GR")).toEqual([]);
  });

  describe("country prefixes", () => {
    it.each(["444555666", "EL444555666", "GR444555666", "el 444 555 666"])(
      "own country, written as %s, finds the contact stored without prefix",
      async (raw) => {
        const c = await contact(orgA, { displayName: "Own " + raw });
        await identifier(orgA, c.id, { value: "444555666" });
        const ids = await contactIdsByTaxId(db, orgA, raw, "GR");
        expect(ids).toContain(c.id);
      },
    );

    it("the same digits with a foreign prefix are another contact", async () => {
      const own = await contact(orgA, { displayName: "Own digits" });
      await identifier(orgA, own.id, { value: "222333444" });
      const foreign = await contact(orgA, {
        displayName: "German",
        countryCode: "DE",
      });
      await identifier(orgA, foreign.id, { value: "DE222333444" });
      expect(await contactIdsByTaxId(db, orgA, "DE222333444", "GR")).toEqual([
        foreign.id,
      ]);
      expect(await contactIdsByTaxId(db, orgA, "EL222333444", "GR")).toEqual([
        own.id,
      ]);
    });

    it("a foreign prefix is kept when stored", async () => {
      const rows = taxIdentifierRows(
        orgA,
        "c",
        { vatNumber: "de 123456789" },
        "GR",
        "DE",
      );
      expect(rows[0].value).toBe("DE123456789");
    });
  });

  it("does not match an empty tax ID", async () => {
    await contact(orgA, { displayName: "No VAT" });
    expect(
      await asApp(orgA, (tx) => contactIdsByTaxId(tx, orgA, "", "GR")),
    ).toEqual([]);
  });
});
