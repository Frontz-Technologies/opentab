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
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";
import { setSharedDb } from "../helpers/shared-db-mock";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  authorize: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  createSupplierContact,
  findContactByVat,
} from "@/app/(app)/expenses/actions";
import { contactIdsByTaxId } from "@/lib/contacts";
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import { clientContactFor } from "@/lib/country/providers/gr/integrations/mydata/inbound/contacts";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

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
      .values({ name: "A", slug: "finders-a", countryCode: "GR" })
      .returning();
    const [b] = await db
      .insert(organisations)
      .values({ name: "B", slug: "finders-b", countryCode: "GR" })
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

  it("findContactByVat finds a contact by its identifier", async () => {
    const c = await contact(
      orgA,
      { countryCode: "GR" },
      { value: "123456789" },
    );
    expect(await findContactByVat(" el 123 456 789 ")).toMatchObject({
      id: c.id,
      vatNumber: "EL123456789",
    });
  });

  it("findContactByVat gives null for an empty value or another organisation's contact", async () => {
    await contact(orgB, { countryCode: "GR" }, { value: "123456789" });
    expect(await findContactByVat("   ")).toBeNull();
    expect(await findContactByVat("123456789")).toBeNull();
  });

  it("findContactByVat refuses a caller without a session", async () => {
    sessionMock.mockResolvedValue(null);
    await expect(findContactByVat("123")).rejects.toThrow("Unauthorized");
  });

  it("createSupplierContact returns the contact an identifier already names", async () => {
    const c = await contact(
      orgA,
      { countryCode: "GR" },
      { value: "123456789" },
    );
    const out = await createSupplierContact({
      supplierName: "Other name",
      supplierVat: "el 123456789",
    });
    expect(out).toMatchObject({ success: true, contact: { id: c.id } });
    const [{ n }] = await db
      .select({ n: count() })
      .from(contacts)
      .where(eq(contacts.orgId, orgA));
    expect(n).toBe(1);
  });

  it("createSupplierContact with several matches returns the oldest and makes no contact", async () => {
    // A German organisation: a bare number has no country of its own, the
    // contact is stored in the organisation's country and found there.
    const [orgDe] = await db
      .insert(organisations)
      .values({ name: "DE org", slug: "finders-de", countryCode: "DE" })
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
    const out = await createSupplierContact({
      supplierName: "Anyone",
      supplierVat: "811111111",
    });
    expect(out).toMatchObject({ success: true, contact: { id: older.id } });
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

  it("createSupplierContact refuses an empty name", async () => {
    const out = await createSupplierContact({
      supplierName: "  ",
      supplierVat: "123",
    });
    expect(out.success).toBe(false);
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
    expect(found).toMatchObject({ id: c.id, vatNumber: "EL094014201" });
  });

  it("createSupplierContact stores the bare tax ID, its country and the office", async () => {
    const out = await createSupplierContact({
      supplierName: "New Vendor",
      supplierVat: "el 987654321",
      taxOffice: "Office C",
    });
    expect(out).toMatchObject({
      success: true,
      contact: { vatNumber: "EL987654321" },
    });
    if (!out.success) return;
    const [id] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, out.contact.id));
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
    expect(first.vatNumber).toBe("EL094014201");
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
    expect((await findContactByVat("DE811111111"))?.id).toBe(created.id);
    const greek = await clientContactFor(
      orgA,
      party("811111111", "GR"),
      "Athens SA",
    );
    expect(greek.id).not.toBe(created.id);
  });
});
