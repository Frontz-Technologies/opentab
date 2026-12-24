import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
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

import { createSupplierContact } from "@/app/(app)/expenses/actions";

let db: TestDatabase;
let teardown: () => Promise<void>;

describe("quick create of a supplier with a tax ID that cannot be read", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [org] = await db
      .insert(organisations)
      .values({ name: "Q", slug: "quick-refusal", countryCode: "GR" })
      .returning();
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: org.id, countryCode: "GR" },
    });
  });
  afterAll(async () => teardown());

  it("is refused with a code the dialog translates, and makes no contact", async () => {
    const out = await createSupplierContact({
      supplierName: "Vendor",
      supplierVat: "n/a",
    });
    expect(out).toEqual({ success: false, error: "unreadable_tax_id" });
    expect(await db.select().from(contacts)).toHaveLength(0);
  });

  it("saves a readable one as before", async () => {
    const out = await createSupplierContact({
      supplierName: "Vendor",
      supplierVat: "el 987654321",
    });
    expect(out.success).toBe(true);
    expect(await db.select().from(contacts)).toHaveLength(1);
  });
});
