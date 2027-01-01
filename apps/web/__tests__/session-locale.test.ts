import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  users,
  organisations,
  orgMemberships,
  userPreferences,
} from "@opentab/db/schema";

const { dbHolder, authUser } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  authUser: {
    current: { id: "", name: "", email: "", isDemo: false },
  },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth-server", () => ({
  auth: { api: { getSession: async () => ({ user: authUser.current }) } },
}));

import { getSession } from "@/lib/session";
import { getSystemPrompt } from "@/lib/assistant/system-prompt";
import { contextForWeb } from "@/lib/web-context";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("session user locale", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    await db
      .insert(organisations)
      .values(
        testOrg({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" }),
      );
    for (const id of ["u-el", "u-none", "u-bad", "u-demo"]) {
      await db
        .insert(users)
        .values({ id, email: `${id}@example.test`, name: id });
      await db
        .insert(orgMemberships)
        .values({ userId: id, orgId: ORG, role: "owner" });
    }
    await db.insert(userPreferences).values({ userId: "u-el", locale: "el" });
    await db.insert(userPreferences).values({ userId: "u-bad", locale: "xx" });
    await db.insert(userPreferences).values({ userId: "u-demo", locale: "en" });
  });
  afterAll(async () => teardown());

  const as = (id: string) => {
    authUser.current = {
      id,
      name: id,
      email: `${id}@example.test`,
      isDemo: id === "u-demo",
    };
    return getSession();
  };

  it("gives el to the tool context and the prompt for a Greek preference", async () => {
    const session = await as("u-el");
    expect(session?.user.locale).toBe("el");
    expect((await contextForWeb()).org.locale).toBe("el");
    expect(await getSystemPrompt(session!, "2026-03-09")).toContain(
      "- User language: el",
    );
  });

  it("carries the saved display formats, and none without a row", async () => {
    await db
      .update(userPreferences)
      .set({ numberFormat: "us", dateFormat: "MM/DD/YYYY" })
      .where(eq(userPreferences.userId, "u-el"));
    expect((await as("u-el"))?.user).toMatchObject({
      numberFormat: "us",
      dateFormat: "MM/DD/YYYY",
    });
    expect((await as("u-none"))?.user.numberFormat).toBeUndefined();
  });

  it("gives the context the saved time zone", async () => {
    await db
      .update(users)
      .set({ timezone: "America/New_York" })
      .where(eq(users.id, "u-el"));
    expect((await as("u-el"))?.user.timeZone).toBe("America/New_York");
    expect((await contextForWeb()).org.timeZone).toBe("America/New_York");
  });

  it("falls back to en without a preference or with an unknown one", async () => {
    expect((await as("u-none"))?.user.locale).toBe("en");
    expect((await as("u-bad"))?.user.locale).toBe("en");
  });

  it("counts a language as saved only for a user with a row, never the shared demo user", async () => {
    expect((await as("u-el"))?.user.localeSaved).toBe(true);
    expect((await as("u-none"))?.user.localeSaved).toBe(false);
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    try {
      expect((await as("u-demo"))?.user.localeSaved).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
