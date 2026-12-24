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
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import { clientContactFor } from "@/lib/country/providers/gr/integrations/mydata/inbound/contacts";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

async function contact(
  orgId: string,
  values: Partial<typeof contacts.$inferInsert>,
  id?: { value: string; authority?: string },
) {
  const [row] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Acme", type: "supplier", ...values })
    .returning();
  if (id) {
    await db
      .insert(contactIdentifiers)
      .values({ orgId, contactId: row.id, scheme: "vat", ...id });
  }
  return row;
}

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

  it("matchSupplier finds a supplier that has only an identifier", async () => {
    const c = await contact(orgA, {}, { value: "123456789" });
    expect(await matchSupplier(orgA, "EL123456789", null)).toMatchObject({
      contactId: c.id,
      confidence: "exact_vat",
    });
  });

  it("matchSupplier still finds a supplier made before identifiers", async () => {
    const c = await contact(orgA, { vatNumber: "EL123456789" });
    expect(await matchSupplier(orgA, "EL123456789", null)).toMatchObject({
      contactId: c.id,
    });
  });

  it("matchSupplier never returns another organisation's supplier", async () => {
    await contact(orgB, {}, { value: "123456789" });
    expect(await matchSupplier(orgA, "123456789", null)).toBeNull();
  });

  it("a contact abroad saved without prefix is not the issuer's contact", async () => {
    await contact(orgA, { countryCode: "DE" }, { value: "222333444" });
    expect(await matchSupplier(orgA, "222333444", null, "GR")).toBeNull();
    const found = await clientContactFor(
      orgA,
      { vatNumber: "222333444", country: "GR" } as never,
      "Greek client",
    );
    expect(found.displayName).toBe("Greek client");
  });

  it("findContactByVat finds a contact that has only an identifier", async () => {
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
    await contact(orgB, {}, { value: "123456789" });
    expect(await findContactByVat("   ")).toBeNull();
    expect(await findContactByVat("123456789")).toBeNull();
  });

  it("findContactByVat refuses a caller without a session", async () => {
    sessionMock.mockResolvedValue(null);
    await expect(findContactByVat("123")).rejects.toThrow("Unauthorized");
  });

  it("createSupplierContact returns the contact an identifier already names", async () => {
    const c = await contact(orgA, {}, { value: "123456789" });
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

  it("createSupplierContact refuses an empty name", async () => {
    const out = await createSupplierContact({
      supplierName: "  ",
      supplierVat: "123",
    });
    expect(out.success).toBe(false);
  });

  it("clientContactFor finds a client that has only an identifier", async () => {
    const c = await contact(
      orgA,
      { type: "client", countryCode: "GR" },
      { value: "094014201" },
    );
    const found = await clientContactFor(
      orgA,
      { vatNumber: "094014201", country: "GR" } as never,
      "Someone",
    );
    expect(found).toMatchObject({ id: c.id, vatNumber: "EL094014201" });
  });

  it("createSupplierContact stores the tax ID and office as an identifier, not in the old columns", async () => {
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
    const [old] = await db
      .select()
      .from(contacts)
      .where(eq(contacts.id, out.contact.id));
    expect(old).toMatchObject({ vatNumber: null, taxOffice: null });
    const [id] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, out.contact.id));
    expect(id).toMatchObject({
      scheme: "vat",
      value: "987654321",
      authority: "Office C",
    });
  });

  it("clientContactFor creates a missing client with its tax ID as an identifier, once", async () => {
    const party = { vatNumber: "094014201", country: "GR" } as never;
    const first = await clientContactFor(orgA, party, "Fresh client");
    const second = await clientContactFor(orgA, party, "Fresh client");
    expect(second.id).toBe(first.id);
    expect(first.vatNumber).toBe("EL094014201");
    const ids = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, first.id));
    expect(ids).toHaveLength(1);
  });

  it("a foreign number written without prefix is stored, shown and found with its prefix", async () => {
    const created = await clientContactFor(
      orgA,
      { vatNumber: "811111111", country: "DE" } as never,
      "Berlin GmbH",
    );
    expect(created.vatNumber).toBe("DE811111111");
    const [stored] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, created.id));
    expect(stored.value).toBe("DE811111111");
    expect(await matchSupplier(orgA, "DE811111111", null)).toBeNull();
    const again = await clientContactFor(
      orgA,
      { vatNumber: "DE811111111", country: "DE" } as never,
      "Berlin GmbH",
    );
    expect(again.id).toBe(created.id);
    const greek = await clientContactFor(
      orgA,
      { vatNumber: "811111111", country: "GR" } as never,
      "Athens SA",
    );
    expect(greek.id).not.toBe(created.id);
  });
});
