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

import {
  updateCompanySettings,
  updateOrgTaxSettings,
} from "@/app/(app)/settings/organisation/actions";
import { parseTaxSettings } from "@/lib/reports/tax/settings";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("parseTaxSettings", () => {
  it.each([
    [null, {}],
    [undefined, {}],
    ["junk", {}],
    [[1, 2], {}],
    [{}, {}],
    [{ vatPeriod: "weekly" }, {}],
    [{ vatPeriod: 3, entityType: "ike" }, { entityType: "ike" }],
    [{ entityType: "oe" }, { entityType: "oe" }],
    [{ entityType: "ee" }, { entityType: "ee" }],
    [{ vatPeriod: "monthly", other: "x" }, { vatPeriod: "monthly" }],
    [{ efkaCategory: 9, vatPeriod: "quarterly" }, { vatPeriod: "quarterly" }],
  ])("reads %j as %j", (stored, expected) => {
    expect(parseTaxSettings(stored)).toEqual(expected);
  });
});

describe("company settings: VAT filing period", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;

  const form = (vatPeriod?: string) => {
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
    if (vatPeriod !== undefined) f.set("vatPeriod", vatPeriod);
    return f;
  };
  const stored = async (id: string) =>
    (await db.select().from(organisations).where(eq(organisations.id, id)))[0]
      .taxSettings;
  const store = (id: string, value: unknown) =>
    db
      .update(organisations)
      .set({ taxSettings: value })
      .where(eq(organisations.id, id));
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

  it("saves the period and keeps every other stored key", async () => {
    as(orgA);
    await store(orgA, { entityType: "ike", efkaCategory: 2, extra: "kept" });
    await updateCompanySettings(form("monthly"));
    expect(await stored(orgA)).toEqual({
      entityType: "ike",
      efkaCategory: 2,
      extra: "kept",
      vatPeriod: "monthly",
    });
    await updateCompanySettings(form("quarterly"));
    expect((await stored(orgA)) as any).toMatchObject({
      vatPeriod: "quarterly",
      entityType: "ike",
    });
  });

  it("removes the period when set back to not set, and ignores a form without the field", async () => {
    as(orgA);
    await updateCompanySettings(form("unset"));
    expect(await stored(orgA)).toEqual({
      entityType: "ike",
      efkaCategory: 2,
      extra: "kept",
    });
    await updateCompanySettings(form("monthly"));
    await updateCompanySettings(form());
    expect((await stored(orgA)) as any).toMatchObject({ vatPeriod: "monthly" });
  });

  it("starts from an empty object when nothing or junk is stored, and never touches another org", async () => {
    as(orgA);
    await store(orgA, null);
    await updateCompanySettings(form("quarterly"));
    expect(await stored(orgA)).toEqual({ vatPeriod: "quarterly" });
    await store(orgA, ["junk"]);
    await updateCompanySettings(form("monthly"));
    expect(await stored(orgA)).toEqual({ vatPeriod: "monthly" });
    expect(await stored(orgB)).toBeNull();
  });

  it("rejects an unknown period and a member", async () => {
    as(orgA);
    const before = await stored(orgA);
    const res = await updateCompanySettings(form("weekly"));
    expect(res.success).toBe(false);
    expect(await stored(orgA)).toEqual(before);
    as(orgA, "member");
    await expect(updateCompanySettings(form("monthly"))).resolves.toMatchObject(
      { error: "forbidden" },
    );
  });

  it("two saves at once do not drop each other's keys", async () => {
    as(orgA);
    await store(orgA, {});
    await Promise.all([
      updateCompanySettings(form("monthly")),
      updateOrgTaxSettings({ entityType: "freelancer", efkaCategory: 3 }),
    ]);
    expect(await stored(orgA)).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 3,
    });
  });

  it("updateOrgTaxSettings merges into the stored object instead of replacing it", async () => {
    as(orgA);
    await store(orgA, { vatPeriod: "quarterly", entityType: "ike" });
    await updateOrgTaxSettings({ efkaCategory: 4 });
    expect(await stored(orgA)).toEqual({
      vatPeriod: "quarterly",
      entityType: "ike",
      efkaCategory: 4,
    });
  });
});
