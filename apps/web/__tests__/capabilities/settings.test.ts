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

const { cookieSet, cookieGet } = vi.hoisted(() => ({
  cookieSet: vi.fn(),
  cookieGet: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: cookieSet, get: cookieGet }),
}));

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  contacts,
  documentSeries,
  documents,
  expenseCategories,
  organisations,
  userPreferences,
  users,
} from "@opentab/db/schema";
import { clearOrgData } from "@/lib/demo/populate";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  ORG,
  approved,
  ctxFor,
  setupDb,
  USER,
} from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const OTHER_USER = "55555555-5555-4555-8555-555555555555";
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
  const now = new Date();
  await db
    .insert(users)
    .values(
      [USER, OTHER_USER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing();
});
afterAll(() => teardown());
beforeEach(async () => {
  cookieSet.mockReset();
  cookieGet.mockReset();
  await db.delete(expenseCategories);
  await db.delete(documentSeries);
  await db.delete(userPreferences);
  await db.delete(contacts);
});

async function seedCategory(
  orgId: string,
  code: string,
  extra: { isDefault?: boolean } = {},
) {
  const [r] = await db
    .insert(expenseCategories)
    .values({ orgId, groupCode: "rent", code, name: code, ...extra })
    .returning();
  return r;
}

const catRow = async (id: string) =>
  (
    await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.id, id))
  )[0];
const seqRow = async () =>
  (
    await db
      .select()
      .from(documentSeries)
      .where(
        and(
          eq(documentSeries.orgId, ORG),
          eq(documentSeries.kind, "invoice"),
          eq(documentSeries.isDefault, true),
        ),
      )
  )[0];
const prefRow = async (userId = USER) =>
  (
    await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
  )[0];

describe("set_expense_category_active", () => {
  it("sets active to the sent value, and a retry changes nothing", async () => {
    const { id } = await seedCategory(ORG, "a_rent");
    for (let i = 0; i < 2; i++) {
      const r = await execute(
        "set_expense_category_active",
        { id, active: false },
        ctxFor(db),
      );
      expect(r.ok).toBe(true);
      expect((await catRow(id)).active).toBe(false);
    }
    await execute(
      "set_expense_category_active",
      { id, active: true },
      ctxFor(db),
    );
    expect((await catRow(id)).active).toBe(true);
  });

  it("does not find another org's category, and leaves it", async () => {
    const { id } = await seedCategory(OTHER, "b_rent");
    const r = await execute(
      "set_expense_category_active",
      { id, active: false },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await catRow(id)).active).toBe(true);
  });

  it("is forbidden for a role without books.write", async () => {
    const { id } = await seedCategory(ORG, "a_rent");
    const r = await execute(
      "set_expense_category_active",
      { id, active: false },
      ctxFor(db, { role: "accountant" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect((await catRow(id)).active).toBe(true);
  });
});

describe("delete_expense_category", () => {
  it("removes a non-default row", async () => {
    const { id } = await seedCategory(ORG, "a_rent");
    expect(
      (await execute("delete_expense_category", { id }, ctxFor(db))).ok,
    ).toBe(true);
    expect(await catRow(id)).toBeUndefined();
  });

  it("refuses a default row, names the next step and keeps it", async () => {
    const { id } = await seedCategory(ORG, "a_rent", { isDefault: true });
    const r = await execute("delete_expense_category", { id }, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(!r.ok && r.error.nextActions).toContain(
      "set_expense_category_active",
    );
    expect(await catRow(id)).toBeDefined();
  });

  it("does not find another org's category", async () => {
    const { id } = await seedCategory(OTHER, "b_rent");
    const r = await execute("delete_expense_category", { id }, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await catRow(id)).toBeDefined();
  });

  it("is refused on the agent channel", async () => {
    const { id } = await seedCategory(ORG, "a_rent");
    const r = await execute(
      "delete_expense_category",
      { id },
      ctxFor(db, { channel: "agent" }),
    );
    expect(r.ok).toBe(false);
    expect(await catRow(id)).toBeDefined();
  });
});

describe("update_invoice_numbering", () => {
  const valid = {
    prefix: "INV-",
    digitCount: "4",
    includeYear: "true",
    pattern: "{prefix}{year}-{counter:4}",
  };

  it("creates the row on the first save", async () => {
    expect(
      (await execute("update_invoice_numbering", valid, ctxFor(db))).ok,
    ).toBe(true);
    expect(await seqRow()).toMatchObject({
      orgId: ORG,
      prefix: "INV-",
      digitCount: 4,
      includeYear: true,
      pattern: "{prefix}{year}-{counter:4}",
    });
  });

  it("writes no row to the old invoice_number_sequence table", async () => {
    await execute("update_invoice_numbering", valid, ctxFor(db));
    const result = (await db.execute(
      sql`select count(*)::int as n from invoice_number_sequence`,
    )) as unknown;
    const rows = Array.isArray(result)
      ? result
      : ((result as { rows: unknown[] }).rows as unknown[]);
    expect(rows[0]).toMatchObject({ n: 0 });
  });

  it("a patch keeps the fields it does not send", async () => {
    await execute("update_invoice_numbering", valid, ctxFor(db));
    await execute("update_invoice_numbering", { prefix: "X-" }, ctxFor(db));
    expect(await seqRow()).toMatchObject({
      prefix: "X-",
      digitCount: 4,
      includeYear: true,
      pattern: "{prefix}{year}-{counter:4}",
    });
  });

  it("an empty pattern clears it", async () => {
    await execute("update_invoice_numbering", valid, ctxFor(db));
    await execute("update_invoice_numbering", { pattern: "" }, ctxFor(db));
    expect(await seqRow()).toMatchObject({ pattern: null });
  });

  it.each([{ digitCount: "2" }, { pattern: "{prefix}{year}" }])(
    "rejects %j and stores nothing",
    async (bad) => {
      const r = await execute(
        "update_invoice_numbering",
        { ...valid, ...bad },
        ctxFor(db),
      );
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await seqRow()).toBeUndefined();
    },
  );

  it.each([
    ["3.5", "number_not_whole"],
    ["11", "number_out_of_range"],
    ["abc", "number_invalid"],
    ["", "number_invalid"],
    [null, "number_invalid"],
  ])("refuses digitCount %j with code %s", async (digitCount, code) => {
    const r = await execute(
      "update_invoice_numbering",
      { ...valid, digitCount },
      ctxFor(db),
    );
    expect(!r.ok && r.error.issues?.map((i) => i.message)).toContain(code);
    expect(await seqRow()).toBeUndefined();
  });

  it("is forbidden for a role without settings.manage", async () => {
    const r = await execute(
      "update_invoice_numbering",
      valid,
      ctxFor(db, { role: "accountant" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await seqRow()).toBeUndefined();
  });
});

describe("update_user_preferences", () => {
  it("creates on the first call and patches on the second", async () => {
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    expect(await prefRow()).toMatchObject({ theme: "light", locale: "en" });
    await execute("update_user_preferences", { locale: "el" }, ctxFor(db));
    expect(await prefRow()).toMatchObject({ theme: "light", locale: "el" });
  });

  it("a first save of another field keeps the language the page shows", async () => {
    cookieGet.mockReturnValue({ value: "el" });
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    expect(await prefRow()).toMatchObject({ theme: "light", locale: "el" });
  });

  it("a later save of another field leaves the saved language alone", async () => {
    await execute("update_user_preferences", { locale: "es" }, ctxFor(db));
    cookieGet.mockReturnValue({ value: "el" });
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    expect(await prefRow()).toMatchObject({ theme: "light", locale: "es" });
  });

  it("a first save without a cookie, or from an agent, uses the context language", async () => {
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    expect((await prefRow()).locale).toBe("en");
    await db.delete(userPreferences).where(eq(userPreferences.userId, USER));
    cookieGet.mockReturnValue({ value: "el" });
    // An agent cannot save preferences: they show no diff, so no proposal exists.
    const refused = await execute(
      "update_user_preferences",
      { theme: "light" },
      ctxFor(db, { channel: "agent" }),
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await prefRow()).toBeUndefined();
  });

  it("an unknown cookie value is not stored", async () => {
    cookieGet.mockReturnValue({ value: "fr" });
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    expect((await prefRow()).locale).toBe("en");
  });

  it("reads the checkbox values", async () => {
    await execute(
      "update_user_preferences",
      { notifyInvoicePaid: "false" },
      ctxFor(db),
    );
    expect((await prefRow()).notifyInvoicePaid).toBe(false);
    await execute(
      "update_user_preferences",
      { notifyInvoicePaid: "on" },
      ctxFor(db),
    );
    expect((await prefRow()).notifyInvoicePaid).toBe(true);
  });

  it("ignores fields that are not preferences", async () => {
    await execute(
      "update_user_preferences",
      { theme: "light", userId: OTHER_USER },
      ctxFor(db),
    );
    expect(await prefRow(OTHER_USER)).toBeUndefined();
    expect(await prefRow()).toMatchObject({ theme: "light" });
  });

  it("rejects an over-long locale and stores nothing", async () => {
    const r = await execute(
      "update_user_preferences",
      { locale: "toolongvalue" },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await prefRow()).toBeUndefined();
  });

  it.each([
    ["theme", "neon"],
    ["density", "tiny"],
    ["dateFormat", "YYYY/DD/MM"],
    ["numberFormat", "xx"],
    ["locale", "fr"],
  ])("rejects an unlisted %s and stores nothing", async (field, value) => {
    const r = await execute(
      "update_user_preferences",
      { [field]: value },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await prefRow()).toBeUndefined();
  });

  it("still reads a stored value that is no longer a choice", async () => {
    await db
      .insert(userPreferences)
      .values({ userId: USER, theme: "legacy-theme" });
    const r = await execute("get_user_preferences", {}, ctxFor(db));
    expect(r.ok && r.data).toMatchObject({ theme: "legacy-theme" });
  });

  it("sets the locale cookie on the web only", async () => {
    await execute("update_user_preferences", { locale: "el" }, ctxFor(db));
    expect(cookieSet).toHaveBeenCalledWith("locale", "el", expect.anything());
    cookieSet.mockReset();
    await execute(
      "update_user_preferences",
      { locale: "es" },
      ctxFor(db, { channel: "agent" }),
    );
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("get_user_preferences returns null without a row, then the row", async () => {
    expect(await execute("get_user_preferences", {}, ctxFor(db))).toEqual({
      ok: true,
      data: null,
    });
    await execute("update_user_preferences", { theme: "light" }, ctxFor(db));
    const r = await execute("get_user_preferences", {}, ctxFor(db));
    expect(r.ok && r.data).toMatchObject({ theme: "light" });
  });
});

describe("update_profile", () => {
  it("changes the caller's name only", async () => {
    expect(
      (await execute("update_profile", { name: "Renamed" }, ctxFor(db))).ok,
    ).toBe(true);
    const [me] = await db.select().from(users).where(eq(users.id, USER));
    const [other] = await db
      .select()
      .from(users)
      .where(eq(users.id, OTHER_USER));
    expect(me.name).toBe("Renamed");
    expect(other.name).toBe(OTHER_USER);
  });

  it.each(["", "   "])(
    "refuses the blank name %j with a code",
    async (name) => {
      const r = await execute("update_profile", { name }, ctxFor(db));
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(!r.ok && r.error.issues?.map((i) => i.message)).toContain(
        "name_required",
      );
    },
  );
});

describe("reset_demo_organisation", () => {
  it("is unavailable when demo mode is off", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "");
    const r = await execute("reset_demo_organisation", {}, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    vi.unstubAllEnvs();
  });

  it("refuses an organisation that is not a demo", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    const r = await execute("reset_demo_organisation", {}, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    vi.unstubAllEnvs();
  });

  it("resets the own organisation and leaves other organisations alone", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    try {
      await db
        .update(organisations)
        .set({ isDemo: true })
        .where(eq(organisations.id, ORG));
      await db.insert(contacts).values([
        { orgId: OTHER, displayName: "Other keeps me" },
        { orgId: ORG, displayName: "Own marker" },
      ]);

      const result = await execute("reset_demo_organisation", {}, ctxFor(db));
      expect(result).toEqual({ ok: true, data: { reset: true } });

      const own = await db
        .select()
        .from(contacts)
        .where(eq(contacts.orgId, ORG));
      expect(own.length).toBeGreaterThan(0);
      expect(own.map((c) => c.displayName)).not.toContain("Own marker");
      expect(
        (
          await db
            .select()
            .from(documents)
            .where(and(eq(documents.orgId, ORG), eq(documents.kind, "invoice")))
        ).length,
      ).toBeGreaterThan(0);
      const other = await db
        .select()
        .from(contacts)
        .where(eq(contacts.orgId, OTHER));
      expect(other.map((c) => c.displayName)).toEqual(["Other keeps me"]);
    } finally {
      vi.unstubAllEnvs();
      await clearOrgData(db, ORG);
      await db
        .update(organisations)
        .set({ isDemo: false })
        .where(eq(organisations.id, ORG));
    }
  });

  it("removes the stored files after the commit", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    const uploads = mkdtempSync(join(tmpdir(), "reset-cap-"));
    try {
      await db
        .update(organisations)
        .set({ isDemo: true })
        .where(eq(organisations.id, ORG));
      const file = join(uploads, ORG, "expenses", "tmp", "a.pdf");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "x");
      const past = new Date("2020-01-01T00:00:00Z"); // before the context clock
      utimesSync(file, past, past);
      vi.stubEnv("UPLOADS_DIR", uploads);
      expect(await execute("reset_demo_organisation", {}, ctxFor(db))).toEqual({
        ok: true,
        data: { reset: true },
      });
      expect(existsSync(file)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      rmSync(uploads, { recursive: true, force: true });
      await clearOrgData(db, ORG);
      await db
        .update(organisations)
        .set({ isDemo: false })
        .where(eq(organisations.id, ORG));
    }
  });

  it("is refused for an admin: the owner only", async () => {
    const r = await execute(
      "reset_demo_organisation",
      {},
      ctxFor(db, { role: "admin" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});
