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

const tax = (
  input: Record<string, string>,
  over: { role?: "member"; channel?: "agent" | "mcp" } = {},
) => execute("update_organisation_settings", input, ctxFor(db, over));

describe("update_organisation_settings", () => {
  it("maps auto, yes and no to null, true and false for the own org only", async () => {
    for (const [vatStatus, expected] of [
      ["yes", true],
      ["no", false],
      ["auto", null],
    ] as const) {
      expect((await tax(form({ vatStatus }))).ok).toBe(true);
      expect((await row(ORG)).vatRegistered).toBe(expected);
    }
    expect((await row(OTHER)).vatRegistered).toBeNull();
  });

  it("saves company details and tax fields together, or neither", async () => {
    await tax(
      form({
        phone: "55",
        taxId: "123456789",
        taxAuthority: "A",
        country: "GR",
      }),
    );
    expect(await row(ORG)).toMatchObject({
      phone: "55",
      taxId: "123456789",
      taxAuthority: "A",
    });
    const before = await row(ORG);
    const r = await tax(form({ phone: "66", efkaCategory: "9" }));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await row(ORG)).toEqual(before);
  });

  it("leaves the VAT status alone when the field is missing", async () => {
    await tax(form({ vatStatus: "yes" }));
    await tax(form());
    expect((await row(ORG)).vatRegistered).toBe(true);
  });

  it("saves the tax profile, and a later save keeps the keys it omits", async () => {
    await tax(
      form({
        vatPeriod: "quarterly",
        entityType: "freelancer",
        efkaCategory: "3",
        firstYear: "yes",
      }),
    );
    await tax(form({ vatPeriod: "monthly" }));
    expect((await row(ORG)).taxSettings).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 3,
      isFirstYear: true,
    });
    expect((await row(OTHER)).taxSettings).toBeNull();
  });

  it("removes a key sent as unset and keeps the rest", async () => {
    await tax(
      form({
        vatPeriod: "monthly",
        entityType: "freelancer",
        efkaCategory: "6",
      }),
    );
    await tax(form({ efkaCategory: "unset" }));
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
    await tax(form({ vatStatus: "yes", entityType: "freelancer" }));
    const before = await row(ORG);
    const r = await tax(form(bad));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await row(ORG)).toEqual(before);
  });

  it.each([
    ["3.5", "number_not_whole"],
    ["13", "number_out_of_range"],
    ["0", "number_out_of_range"],
    ["", "number_invalid"],
  ])("refuses fiscalYearStart %j with %s", async (fiscalYearStart, code) => {
    const before = await row(ORG);
    const r = await tax(form({ fiscalYearStart }));
    expect(!r.ok && r.error.issues?.map((i) => i.message)).toContain(code);
    expect(await row(ORG)).toEqual(before);
  });

  it("is forbidden for a member and changes nothing", async () => {
    await tax(form({ vatStatus: "yes" }));
    const before = await row(ORG);
    const r = await tax(form({ vatStatus: "no" }), { role: "member" });
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await row(ORG)).toEqual(before);
  });

  it("is refused on the agent and mcp channels", async () => {
    for (const channel of ["agent", "mcp"] as const) {
      const r = await tax({ vatStatus: "yes", entityType: "ike" }, { channel });
      expect(r.ok).toBe(false);
    }
    expect((await row(ORG)).vatRegistered).toBeNull();
    expect((await row(ORG)).taxSettings).toBeNull();
  });
});

describe("update_company_settings", () => {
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

  it("refuses tax, currency and fiscal year fields on every channel and changes nothing", async () => {
    await tax(
      form({
        defaultCurrency: "USD",
        fiscalYearStart: "4",
        vatStatus: "yes",
        entityType: "freelancer",
        taxId: "123456789",
        taxAuthority: "A",
        country: "GR",
      }),
    );
    const before = await row(ORG);
    expect(before).toMatchObject({
      defaultCurrency: "USD",
      fiscalYearStart: 4,
    });
    for (const channel of ["web", "agent", "mcp"] as const) {
      const r = await execute(
        "update_company_settings",
        {
          name: "Renamed",
          defaultCurrency: "EUR",
          fiscalYearStart: "1",
          vatStatus: "no",
          taxId: "987654321",
        },
        ctxFor(db, { channel }),
      );
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      const text = !r.ok && JSON.stringify(r.error.issues);
      for (const key of [
        "defaultCurrency",
        "fiscalYearStart",
        "vatStatus",
        "taxId",
      ])
        expect(text).toContain(key);
    }
    expect(await row(ORG)).toEqual(before);
  });

  it.each([
    ["only tax fields", { vatStatus: "yes", taxId: "123456789" }],
    ["only currency and fiscal year", { defaultCurrency: "USD" }],
    ["only an unknown field", { colour: "red" }],
    ["no fields", {}],
  ])("refuses a call with %s and changes nothing", async (_n, input) => {
    const before = await row(ORG);
    const r = await company(input);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.map((i) => i.message)).toContain(
      "no_company_fields",
    );
    expect(await row(ORG)).toEqual(before);
  });

  it("is forbidden for a member and changes nothing", async () => {
    const r = await company(form({ phone: "9" }), "member");
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect((await row(ORG)).phone).toBeNull();
  });
});
