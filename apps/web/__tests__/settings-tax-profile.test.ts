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

describe("company settings: tax profile", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;

  const form = (fields: Record<string, string> = {}) => {
    const f = new FormData();
    f.set("name", "Acme");
    f.set("defaultCurrency", "EUR");
    f.set("fiscalYearStart", "1");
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
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const stored = async (id: string) =>
    (await db.select().from(organisations).where(eq(organisations.id, id)))[0]
      .taxSettings;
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
        { name: "A", slug: "a-tp" },
        { name: "B", slug: "b-tp" },
      ])
      .returning();
    orgA = rows[0].id;
    orgB = rows[1].id;
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("saves the profile next to the VAT period, for the own org only", async () => {
    as(orgA);
    await updateCompanySettings(form({ vatPeriod: "monthly" }));
    await updateCompanySettings(
      form({
        entityType: "freelancer",
        efkaCategory: "3",
        businessStartYear: "2024",
      }),
    );
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 3,
      businessStartYear: 2024,
    });
    expect(await stored(orgB)).toBeNull();
  });

  it("changes the VAT period without dropping the profile", async () => {
    as(orgA);
    await updateCompanySettings(form({ vatPeriod: "quarterly" }));
    expect(await stored(orgA)).toEqual({
      vatPeriod: "quarterly",
      entityType: "freelancer",
      efkaCategory: 3,
      businessStartYear: 2024,
    });
  });

  it("saves both in one submit and replaces the start year", async () => {
    as(orgA);
    await updateCompanySettings(
      form({
        vatPeriod: "monthly",
        businessStartYear: "2025",
        efkaCategory: "6",
      }),
    );
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 6,
      businessStartYear: 2025,
    });
  });

  it("removes only the keys sent as unset", async () => {
    as(orgA);
    await updateCompanySettings(form({ efkaCategory: "unset" }));
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      businessStartYear: 2025,
    });
  });

  it("leaves the stored profile alone when its fields are missing", async () => {
    as(orgA);
    await updateCompanySettings(form());
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      businessStartYear: 2025,
    });
  });

  it("keeps the conversion switch only while it is yes, and clears the year with an empty field", async () => {
    as(orgA);
    await updateCompanySettings(
      form({ formedByConversionOrMerger: "yes", businessStartYear: "" }),
    );
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      formedByConversionOrMerger: true,
    });
    await updateCompanySettings(form({ formedByConversionOrMerger: "no" }));
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
    });
  });

  it.each<Record<string, string>>([
    { efkaCategory: "0" },
    { efkaCategory: "7" },
    { efkaCategory: "2.5" },
    { entityType: "sole_trader" },
    { businessStartYear: "0" },
    { businessStartYear: "1899" },
    { businessStartYear: String(new Date().getUTCFullYear() + 1) },
    { businessStartYear: "2024.5" },
    { businessStartYear: "abc" },
    { formedByConversionOrMerger: "maybe" },
  ])("rejects %j and stores nothing", async (bad) => {
    as(orgA);
    const before = await stored(orgA);
    const result = await updateCompanySettings(form(bad));
    expect(result).toMatchObject({ success: false });
    expect(await stored(orgA)).toEqual(before);
  });

  it("is refused for a member and without a session", async () => {
    as(orgA, "member");
    await expect(
      updateCompanySettings(form({ entityType: "ae" })),
    ).resolves.toMatchObject({ error: "forbidden" });
    getSessionMock.mockResolvedValue(null);
    await expect(
      updateCompanySettings(form({ entityType: "ae" })),
    ).rejects.toThrow("Unauthorized");
    expect((await stored(orgA)) as { entityType: string }).toMatchObject({
      entityType: "freelancer",
    });
  });
});
