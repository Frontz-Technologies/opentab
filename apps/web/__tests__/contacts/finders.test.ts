import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { count, eq } from "drizzle-orm";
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
import { setSharedDb } from "../helpers/shared-db-mock";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  addSupplierContact,
  findContactByTaxId,
} from "@/app/(app)/expenses/bill-supplier-actions";
import {
  contactIdsByTaxId,
  selectContactsWithVat,
  sourceContactId,
  withVatNumber,
} from "@/lib/contacts";
import { matchSupplier } from "@/lib/expenses/supplier-matching";

const findContact = async (taxId: string) => {
  const found = await findContactByTaxId({ taxId });
  if (!found.ok) throw new Error(found.error.code);
  return found.data.contact;
};

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

/** The client a synced sale names, as it is stored. */
async function clientContactFor(
  orgId: string,
  named: { vatNumber: string; country?: string | null },
  name: string,
) {
  const id = await sourceContactId(db, orgId, "client", {
    taxId: named.vatNumber,
    country: named.country,
    name,
  });
  const [row] = await selectContactsWithVat(db, "GR", {
    id: contacts.id,
    displayName: contacts.displayName,
  }).where(eq(contacts.id, id));
  return withVatNumber(row);
}

async function contact(
  orgId: string,
  values: Partial<typeof contacts.$inferInsert>,
  id?: { value: string; countryCode?: string; authority?: string },
) {
  const [row] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Acme", type: "supplier", ...values })
    .returning();
  if (id) {
    await db.insert(contactIdentifiers).values({
      orgId,
      contactId: row.id,
      scheme: "vat",
      countryCode: values.countryCode ?? undefined,
      ...id,
    });
  }
  return row;
}

const party = (vatNumber: string, country: string) =>
  ({ vatNumber, country }) as never;

describe("finders read the identifier rows", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [a] = await db
      .insert(organisations)
      .values(testOrg({ name: "A", slug: "finders-a", countryCode: "GR" }))
      .returning();
    const [b] = await db
      .insert(organisations)
      .values(testOrg({ name: "B", slug: "finders-b", countryCode: "GR" }))
      .returning();
    orgA = a.id;
    orgB = b.id;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    await db.delete(contacts);
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgA, countryCode: "GR" },
    });
  });

  it("matchSupplier finds a supplier by its identifier", async () => {
    const c = await contact(
      orgA,
      { countryCode: "GR" },
      { value: "123456789" },
    );
    expect(await matchSupplier(db, orgA, "EL123456789", null)).toMatchObject({
      contactId: c.id,
      confidence: "exact_vat",
    });
  });

  it("matchSupplier suggests a supplier by name only when the tax ID agrees", async () => {
    const withId = await contact(
      orgA,
      { displayName: "Bolt Ltd", countryCode: "GR" },
      { value: "111111111" },
    );
    const noId = await contact(orgA, { displayName: "Acme Supplies" });
    const otherOrg = await contact(orgB, { displayName: "Acme Supplies" });
    const name = (vat: string | null, n: string) =>
      matchSupplier(db, orgA, vat, n);
    // Another tax ID, or text that cannot be read: another taxpayer, no suggestion.
    expect(await name("222222222", "Bolt")).toBeNull();
    expect(await name("n/a", "Acme")).toBeNull();
    expect(await name("n/a", "Bolt")).toBeNull();
    // The same tax ID, none stated, or a contact without one: the name suggests.
    expect(await name("EL111111111", "Bolt")).toMatchObject({
      contactId: withId.id,
    });
    expect(await name(null, "Bolt")).toMatchObject({
      contactId: withId.id,
      confidence: "fuzzy_name",
    });
    expect(await name("333333333", "Acme")).toMatchObject({
      contactId: noId.id,
      confidence: "fuzzy_name",
    });
    expect((await name(null, "Acme"))?.contactId).not.toBe(otherOrg.id);
  });

  it("matchSupplier never returns another organisation's supplier", async () => {
    await contact(orgB, { countryCode: "GR" }, { value: "123456789" });
    expect(await matchSupplier(db, orgA, "123456789", null)).toBeNull();
  });

  it("a contact abroad with the same digits is not the issuer's contact", async () => {
    await contact(orgA, { countryCode: "DE" }, { value: "222333444" });
    expect(await matchSupplier(db, orgA, "222333444", null, "GR")).toBeNull();
    const found = await clientContactFor(
      orgA,
      party("222333444", "GR"),
      "Greek client",
    );
    expect(found.displayName).toBe("Greek client");
  });

  it("a saved DE contact and myDATA's number with a country are one contact", async () => {
    const saved = await contact(
      orgA,
      { countryCode: "DE" },
      { value: "811111111" },
    );
    expect(
      (await matchSupplier(db, orgA, "811111111", null, "DE"))?.contactId,
    ).toBe(saved.id);
    expect(
      (await clientContactFor(orgA, party("811111111", "DE"), "Berlin")).id,
    ).toBe(saved.id);
    expect(
      (await clientContactFor(orgA, party("DE811111111", "DE"), "Berlin")).id,
    ).toBe(saved.id);
  });

  it("a synced bill takes the supplier of a tax ID, not an older client with it", async () => {
    const id = { value: "333444555" };
    await contact(orgA, { type: "client", countryCode: "GR" }, id);
    const supplier = await contact(orgA, { countryCode: "GR" }, id);
    const named = { taxId: "333444555", country: "GR", name: "Both" };
    expect(await sourceContactId(db, orgA, "supplier", named)).toBe(
      supplier.id,
    );
  });

  it("findContactByTaxId finds a contact by its identifier", async () => {
    const c = await contact(
      orgA,
      { countryCode: "GR" },
      { value: "123456789" },
    );
    expect(await findContact(" el 123 456 789 ")).toMatchObject({
      id: c.id,
      vatNumber: "123456789",
    });
  });

  it("findContactByTaxId gives null for an empty value or another organisation's contact", async () => {
    await contact(orgB, { countryCode: "GR" }, { value: "123456789" });
    expect(await findContact("   ")).toBeNull();
    expect(await findContact("123456789")).toBeNull();
  });

  it("findContactByTaxId refuses a caller without a session", async () => {
    sessionMock.mockResolvedValue(null);
    await expect(findContact("123")).rejects.toThrow();
  });

  it("addSupplierContact returns the contact an identifier already names", async () => {
    const c = await contact(
      orgA,
      { countryCode: "GR" },
      { value: "123456789" },
    );
    const out = await addSupplierContact({
      supplierName: "Other name",
      supplierVat: "el 123456789",
    });
    expect(out).toMatchObject({ ok: true, data: { id: c.id } });
    const [{ n }] = await db
      .select({ n: count() })
      .from(contacts)
      .where(eq(contacts.orgId, orgA));
    expect(n).toBe(1);
  });

  it("addSupplierContact with several matches returns the oldest and makes no contact", async () => {
    // A German organisation: a bare number has no country of its own, the
    // contact is stored in the organisation's country and found there.
    const [orgDe] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "DE org", slug: "finders-de", countryCode: "DE" }),
      )
      .returning();
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgDe.id, countryCode: "DE" },
    });
    const older = await contact(
      orgDe.id,
      { countryCode: "DE", createdAt: new Date("2026-01-01") },
      { value: "811111111" },
    );
    await contact(
      orgDe.id,
      { countryCode: "DE", createdAt: new Date("2026-02-01") },
      { value: "811111111" },
    );
    const [{ before }] = await db.select({ before: count() }).from(contacts);
    const out = await addSupplierContact({
      supplierName: "Anyone",
      supplierVat: "811111111",
    });
    expect(out).toMatchObject({ ok: true, data: { id: older.id } });
    const [{ after }] = await db.select({ after: count() }).from(contacts);
    expect(after).toBe(before);
  });

  it("a contact whose country is written EL is a contact in Greece", async () => {
    const greek = await contact(
      orgA,
      { countryCode: "EL", createdAt: new Date("2026-03-01") },
      { value: "123456789" },
    );
    await contact(
      orgA,
      { countryCode: "DE", createdAt: new Date("2026-01-01") },
      { value: "123456789" },
    );
    expect(await contactIdsByTaxId(db, orgA, "EL123456789", "GR")).toEqual([
      greek.id,
    ]);
  });

  it("addSupplierContact refuses an empty name", async () => {
    const out = await addSupplierContact({
      supplierName: "  ",
      supplierVat: "123",
    });
    expect(out.ok).toBe(false);
  });

  it("addSupplierContact refuses a tax ID that cannot be read, and makes no contact in any organisation", async () => {
    const out = await addSupplierContact({
      supplierName: "Vendor",
      supplierVat: "n/a",
    });
    expect(out).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    const [{ n }] = await db.select({ n: count() }).from(contacts);
    expect(n).toBe(0);
  });

  it("clientContactFor finds a client by its identifier", async () => {
    const c = await contact(
      orgA,
      { type: "client", countryCode: "GR" },
      { value: "094014201" },
    );
    const found = await clientContactFor(
      orgA,
      party("094014201", "GR"),
      "Someone",
    );
    expect(found).toMatchObject({ id: c.id, vatNumber: "094014201" });
  });

  it("addSupplierContact stores the bare tax ID, its country and the office", async () => {
    const out = await addSupplierContact({
      supplierName: "New Vendor",
      supplierVat: "el 987654321",
      taxOffice: "Office C",
    });
    expect(out).toMatchObject({
      ok: true,
      data: { vatNumber: "987654321" },
    });
    if (!out.ok) return;
    const [id] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, out.data.id));
    expect(id).toMatchObject({
      scheme: "vat",
      value: "987654321",
      countryCode: "GR",
      authority: "Office C",
    });
  });

  it("clientContactFor creates a missing client with its tax ID, once", async () => {
    const p = party("094014201", "GR");
    const first = await clientContactFor(orgA, p, "Fresh client");
    const second = await clientContactFor(orgA, p, "Fresh client");
    expect(second.id).toBe(first.id);
    expect(first.vatNumber).toBe("094014201");
    const ids = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, first.id));
    expect(ids).toHaveLength(1);
  });

  it("a foreign number is stored bare with its country, shown with its prefix, and found", async () => {
    const created = await clientContactFor(
      orgA,
      party("811111111", "DE"),
      "Berlin GmbH",
    );
    expect(created.vatNumber).toBe("DE811111111");
    const [stored] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, created.id));
    expect(stored).toMatchObject({ value: "811111111", countryCode: "DE" });
    expect((await findContact("DE811111111"))?.id).toBe(created.id);
    const greek = await clientContactFor(
      orgA,
      party("811111111", "GR"),
      "Athens SA",
    );
    expect(greek.id).not.toBe(created.id);
  });
});
