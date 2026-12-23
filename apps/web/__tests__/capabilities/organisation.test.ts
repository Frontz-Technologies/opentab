import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { organisations } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values({
    id: OTHER,
    name: "Other",
    slug: "other",
    defaultCurrency: "EUR",
  });
});
afterAll(() => teardown());
beforeEach(async () => {
  await db
    .update(organisations)
    .set({
      name: "Acme",
      defaultCurrency: "EUR",
      vatRegistered: null,
      taxSettings: null,
      phone: null,
    })
    .where(eq(organisations.id, ORG));
});

/** A form as it arrives: every field a string. */
const form = (fields: Record<string, string> = {}) => ({
  name: "Acme",
  defaultCurrency: "EUR",
  fiscalYearStart: "1",
  ...fields,
});

const row = async (id: string) =>
  (await db.select().from(organisations).where(eq(organisations.id, id)))[0];

const company = (input: Record<string, string>, role?: "member") =>
  execute("update_company_settings", input, ctxFor(db, { role }));

describe("update_company_settings", () => {
  it("maps auto, yes and no to null, true and false for the own org only", async () => {
    for (const [vatStatus, expected] of [
      ["yes", true],
      ["no", false],
      ["auto", null],
    ] as const) {
      expect((await company(form({ vatStatus }))).ok).toBe(true);
      expect((await row(ORG)).vatRegistered).toBe(expected);
    }
    expect((await row(OTHER)).vatRegistered).toBeNull();
  });

  it("leaves the VAT status alone when the field is missing", async () => {
    await company(form({ vatStatus: "yes" }));
    await company(form());
    expect((await row(ORG)).vatRegistered).toBe(true);
  });

  it("patches only what it is sent, and clears a field sent empty", async () => {
    await company({ phone: "123" });
    expect(await row(ORG)).toMatchObject({
      name: "Acme",
      defaultCurrency: "EUR",
      phone: "123",
    });
    await company({ phone: "" });
    expect((await row(ORG)).phone).toBeNull();
  });

  it("saves the tax profile, and a later save keeps the keys it omits", async () => {
    await company(
      form({
        vatPeriod: "quarterly",
        entityType: "freelancer",
        efkaCategory: "3",
        firstYear: "yes",
      }),
    );
    await company(form({ vatPeriod: "monthly" }));
    expect((await row(ORG)).taxSettings).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 3,
      isFirstYear: true,
    });
    expect((await row(OTHER)).taxSettings).toBeNull();
  });

  it("removes a key sent as unset and keeps the rest", async () => {
    await company(
      form({
        vatPeriod: "monthly",
        entityType: "freelancer",
        efkaCategory: "6",
      }),
    );
    await company(form({ efkaCategory: "unset" }));
    expect((await row(ORG)).taxSettings).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
    });
  });

  it.each<Record<string, string>>([
    { efkaCategory: "0" },
    { efkaCategory: "7" },
    { efkaCategory: "2.5" },
    { entityType: "sole_trader" },
    { firstYear: "maybe" },
  ])("rejects %j and stores nothing", async (bad) => {
    await company(form({ vatStatus: "yes", entityType: "freelancer" }));
    const before = await row(ORG);
    const r = await company(form(bad));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await row(ORG)).toEqual(before);
  });

  it("is forbidden for a member and changes nothing", async () => {
    await company(form({ vatStatus: "yes" }));
    const before = await row(ORG);
    const r = await company(form({ vatStatus: "no" }), "member");
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await row(ORG)).toEqual(before);
  });
});

describe("update_tax_settings", () => {
  it("merges into the stored object and keeps every other key", async () => {
    await db
      .update(organisations)
      .set({ taxSettings: { vatPeriod: "quarterly", extra: "kept" } })
      .where(eq(organisations.id, ORG));
    const r = await execute(
      "update_tax_settings",
      { efkaCategory: 4 },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect((await row(ORG)).taxSettings).toEqual({
      vatPeriod: "quarterly",
      extra: "kept",
      efkaCategory: 4,
    });
    expect((await row(OTHER)).taxSettings).toBeNull();
  });

  it("rejects an unknown period and stores nothing", async () => {
    const r = await execute(
      "update_tax_settings",
      { vatPeriod: "weekly" },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect((await row(ORG)).taxSettings).toBeNull();
  });

  it("is refused on the agent channel", async () => {
    const r = await execute(
      "update_tax_settings",
      { vatPeriod: "monthly" },
      ctxFor(db, { channel: "agent" }),
    );
    expect(r.ok).toBe(false);
    expect((await row(ORG)).taxSettings).toBeNull();
  });
});
