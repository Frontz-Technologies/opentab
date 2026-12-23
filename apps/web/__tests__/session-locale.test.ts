import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  users,
  organisations,
  orgMemberships,
  userPreferences,
} from "@opentab/db/schema";

const { dbHolder, authUser } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  authUser: { current: { id: "", name: "", email: "" } },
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
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import { getToolContext } from "@/lib/tool-catalogue/context";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("session user locale", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    await db
      .insert(organisations)
      .values({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" });
    for (const id of ["u-el", "u-none", "u-bad"]) {
      await db
        .insert(users)
        .values({ id, email: `${id}@example.test`, name: id });
      await db
        .insert(orgMemberships)
        .values({ userId: id, orgId: ORG, role: "owner" });
    }
    await db.insert(userPreferences).values({ userId: "u-el", locale: "el" });
    await db.insert(userPreferences).values({ userId: "u-bad", locale: "xx" });
  });
  afterAll(async () => teardown());

  const as = (id: string) => {
    authUser.current = { id, name: id, email: `${id}@example.test` };
    return getSession();
  };

  it("gives el to the tool context and the prompt for a Greek preference", async () => {
    const session = await as("u-el");
    expect(session?.user.locale).toBe("el");
    expect((await getToolContext(session!)).org.locale).toBe("el");
    expect(await getSystemPrompt(session!, "2026-03-09")).toContain(
      "- User language: el",
    );
  });

  it("falls back to en without a preference or with an unknown one", async () => {
    expect((await as("u-none"))?.user.locale).toBe("en");
    expect((await as("u-bad"))?.user.locale).toBe("en");
  });
});
