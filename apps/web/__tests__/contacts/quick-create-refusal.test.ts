import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { eq, inArray } from "drizzle-orm";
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
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  authorize: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { addSupplierContact } from "@/app/(app)/expenses/bill-supplier-actions";

let db: TestDatabase;
let teardown: () => Promise<void>;

describe("quick create of a supplier with a tax ID that cannot be read", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: "Q", slug: "quick-refusal", countryCode: "GR" }))
      .returning();
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: org.id, countryCode: "GR" },
    });
  });
  afterAll(async () => teardown());

  it("is refused with a reason the dialog translates, and makes no contact", async () => {
    const out = await addSupplierContact({
      supplierName: "Vendor",
      supplierVat: "n/a",
    });
    expect(out).toMatchObject({
      ok: false,
      error: { issues: [{ path: "vatNumber", message: "tax_id_unreadable" }] },
    });
    expect(await db.select().from(contacts)).toHaveLength(0);
  });

  it("saves a readable one as before", async () => {
    const out = await addSupplierContact({
      supplierName: "Vendor",
      supplierVat: "el 987654321",
    });
    expect(out.ok).toBe(true);
    expect(await db.select().from(contacts)).toHaveLength(1);
  });

  it("every spelling of one tax ID finds the one contact", async () => {
    const make = (supplierVat: string) =>
      addSupplierContact({ supplierName: "Spelled", supplierVat });
    const first = await make("EL 555666777");
    const ids = new Set<string>();
    for (const v of [
      "555666777",
      "ΕΛ555666777",
      "AFM 555666777",
      "555-666-777",
    ]) {
      const out = await make(v);
      if (out.ok) ids.add(out.data.id);
    }
    expect(first.ok && ids).toEqual(new Set([first.ok ? first.data.id : ""]));
    const rows = await db
      .select()
      .from(contacts)
      .where(eq(contacts.displayName, "Spelled"));
    expect(rows).toHaveLength(1);
    const stored = await db
      .select({ value: contactIdentifiers.value })
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, rows[0].id));
    expect(stored.map((r) => r.value)).toEqual(["555666777"]);
  });

  it("keeps the country the tax ID names, and the organisation country for a bare number", async () => {
    const german = await addSupplierContact({
      supplierName: "Berlin GmbH",
      supplierVat: "de 811 111 111",
    });
    const bare = await addSupplierContact({
      supplierName: "Athens Ltd",
      supplierVat: "811111112",
    });
    expect(german.ok && german.data.id).toBeTruthy();
    const rows = await db
      .select({ name: contacts.displayName, country: contacts.countryCode })
      .from(contacts)
      .where(inArray(contacts.displayName, ["Berlin GmbH", "Athens Ltd"]));
    expect(Object.fromEntries(rows.map((r) => [r.name, r.country]))).toEqual({
      "Berlin GmbH": "DE",
      "Athens Ltd": "GR",
    });
    expect(bare.ok).toBe(true);
  });

  it("an oversize input is refused", async () => {
    const out = await addSupplierContact({
      supplierName: "Big",
      supplierVat: "1".repeat(100_000),
    });
    expect(out).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "supplierVat", message: "text_too_long" }],
      },
    });
  });
});
