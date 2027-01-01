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
import { testOrg } from "@opentab/db/test-utils";

const OTHER = "22222222-2222-4222-8222-222222222222";
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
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

  it("an empty country is refused", async () => {
    await tax(form({ country: "GR" }));
    const before = await row(ORG);
    const r = await tax(form({ country: "" }));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await row(ORG)).toEqual(before);
  });

  it("a change of country leaves the currency", async () => {
    await tax(form({ country: "GR", defaultCurrency: "USD" }));
    expect((await row(ORG)).defaultCurrency).toBe("USD");
    // A save without a currency field changes the country only.
    const r = await tax({ name: "Acme", country: "DE" });
    expect(r.ok).toBe(true);
    const org = await row(ORG);
    expect(org.defaultCurrency).toBe("USD");
    expect(org.countryCode).toBe("DE");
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
        businessStartYear: "2024",
        formedByConversionOrMerger: "yes",
      }),
    );
    await tax(form({ vatPeriod: "monthly" }));
    expect((await row(ORG)).taxSettings).toEqual({
      vatPeriod: "monthly",
      entityType: "freelancer",
      efkaCategory: 3,
      businessStartYear: 2024,
      formedByConversionOrMerger: true,
    });
    expect((await row(OTHER)).taxSettings).toBeNull();
  });

  it("replaces the start year and clears it with an empty field", async () => {
    await tax(form({ businessStartYear: "2025", entityType: "freelancer" }));
    expect((await row(ORG)).taxSettings).toMatchObject({
      businessStartYear: 2025,
      entityType: "freelancer",
    });
    await tax(form({ businessStartYear: "" }));
    expect((await row(ORG)).taxSettings).toEqual({ entityType: "freelancer" });
    await tax(form({ businessStartYear: "2025" }));
    await tax(form());
    expect((await row(ORG)).taxSettings).toEqual({
      entityType: "freelancer",
      businessStartYear: 2025,
    });
  });

  it("takes the company's new year, late in the UTC evening", async () => {
    await tax(form({ country: "GR", timeZone: "Europe/Athens" }));
    // 00:30 on 1 January in Greece.
    const now = () => new Date("2030-12-31T22:30:00Z");
    const r = await execute(
      "update_organisation_settings",
      form({ businessStartYear: "2031" }),
      ctxFor(db, { now }),
    );
    expect(r.ok).toBe(true);
  });

  it("removes the conversion switch when it is sent as no", async () => {
    await tax(form({ formedByConversionOrMerger: "yes" }));
    expect((await row(ORG)).taxSettings).toEqual({
      formedByConversionOrMerger: true,
    });
    await tax(form({ formedByConversionOrMerger: "no" }));
    expect((await row(ORG)).taxSettings).not.toHaveProperty(
      "formedByConversionOrMerger",
    );
  });

  it.each([
    ["businessStartYear", "0", "number_out_of_range"],
    ["businessStartYear", "1899", "number_out_of_range"],
    [
      "businessStartYear",
      String(new Date().getUTCFullYear() + 1),
      "start_year_in_future",
    ],
    ["businessStartYear", "2024.5", "number_not_whole"],
    ["businessStartYear", "abc", "number_invalid"],
    ["businessStartYear", "false", "number_invalid"],
    ["formedByConversionOrMerger", "maybe", undefined],
  ] as const)(
    "refuses %s=%j and stores nothing",
    async (field, value, code) => {
      await tax(form({ entityType: "ike", businessStartYear: "2024" }));
      const before = await row(ORG);
      const r = await tax(form({ [field]: value }));
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      const messages = r.ok
        ? []
        : (r.error.issues?.map((i) => i.message) ?? []);
      if (code) expect(messages).toContain(code);
      expect(await row(ORG)).toEqual(before);
    },
  );

  it("refuses a boolean and an array start year, and clears it on null", async () => {
    await tax(form({ businessStartYear: "2025" }));
    for (const bad of [false, true, []]) {
      const before = await row(ORG);
      const r = await execute(
        "update_organisation_settings",
        { ...form(), businessStartYear: bad },
        ctxFor(db),
      );
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await row(ORG)).toEqual(before);
    }
    const r = await execute(
      "update_organisation_settings",
      { ...form(), businessStartYear: null },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect((await row(ORG)).taxSettings ?? {}).not.toHaveProperty(
      "businessStartYear",
    );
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
    for (const channel of ["web", "agent"] as const) {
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

  it("refuses the start year and the conversion switch on every channel", async () => {
    for (const channel of ["web", "agent"] as const) {
      const r = await execute(
        "update_company_settings",
        {
          name: "Renamed",
          businessStartYear: "2024",
          formedByConversionOrMerger: "yes",
        },
        ctxFor(db, { channel }),
      );
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      const text = !r.ok ? JSON.stringify(r.error.issues) : "";
      expect(text).toContain("businessStartYear");
      expect(text).toContain("formedByConversionOrMerger");
    }
    expect((await row(ORG)).taxSettings).toBeNull();
    expect((await row(ORG)).name).toBe("Acme");
  });

  it("is forbidden for a member and changes nothing", async () => {
    const r = await company(form({ phone: "9" }), "member");
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect((await row(ORG)).phone).toBeNull();
  });
});
