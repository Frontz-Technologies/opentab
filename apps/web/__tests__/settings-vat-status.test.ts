import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  getSessionMock: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { updateCompanySettings } from "@/app/(app)/settings/organisation/actions";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("company settings: VAT status", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;

  const form = (vatStatus?: string) => {
    const f = new FormData();
    f.set("name", "Acme");
    f.set("defaultCurrency", "EUR");
    f.set("fiscalYearStart", "1");
    // The real form always sends every field.
    for (const k of [
      "taxId",
      "taxAuthority",
      "country",
      "addressLine1",
      "addressLine2",
      "city",
      "postalCode",
      "region",
      "phone",
      "email",
    ])
      f.set(k, "");
    if (vatStatus !== undefined) f.set("vatStatus", vatStatus);
    return f;
  };
  const setting = async (id: string) =>
    (await db.select().from(organisations).where(eq(organisations.id, id)))[0]
      .vatRegistered;
  const as = (id: string, role = "owner") =>
    getSessionMock.mockResolvedValue({
      user: { id: "u", name: "U" },
      role,
      org: { id, name: "Acme", setupCompletedSteps: [] },
    });

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    const rows = await db
      .insert(organisations)
      .values([
        { name: "A", slug: "a-vs" },
        { name: "B", slug: "b-vs" },
      ])
      .returning();
    orgA = rows[0].id;
    orgB = rows[1].id;
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("maps auto, yes and no to null, true and false for the own org only", async () => {
    as(orgA);
    await updateCompanySettings(form("yes"));
    expect(await setting(orgA)).toBe(true);
    expect(await setting(orgB)).toBeNull();
    await updateCompanySettings(form("no"));
    expect(await setting(orgA)).toBe(false);
    await updateCompanySettings(form("auto"));
    expect(await setting(orgA)).toBeNull();
  });

  it("leaves the stored setting alone when the field is missing", async () => {
    as(orgA);
    await updateCompanySettings(form("yes"));
    await updateCompanySettings(form());
    expect(await setting(orgA)).toBe(true);
  });

  it("rejects an unknown value and does not change the setting", async () => {
    as(orgA);
    const result = await updateCompanySettings(form("maybe"));
    expect(result).toMatchObject({ success: false });
    expect(await setting(orgA)).toBe(true);
  });

  it("is refused for a member", async () => {
    as(orgA, "member");
    await expect(updateCompanySettings(form("no"))).resolves.toMatchObject({
      error: "forbidden",
    });
    expect(await setting(orgA)).toBe(true);
  });
});
