import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { userPreferences } from "@opentab/db/schema";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";

const { dbHolder, zone } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  zone: { value: "Europe/Athens" },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// The zone rule itself (saved zone, else the country default) is the tool
// context's; this test checks that the page takes its zone from there.
vi.mock("@/lib/tool-catalogue", () => ({
  getToolContext: async () => ({ org: { timeZone: zone.value } }),
}));

import { getUserFormatPrefs } from "@/app/(app)/accountant/user-format-prefs";

const sessionOf = (userId: string) =>
  ({ user: { id: userId } }) as Parameters<typeof getUserFormatPrefs>[0];

describe("getUserFormatPrefs", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => {
    await teardown();
  });

  it("returns the saved formats and the context's time zone", async () => {
    const org = await seedOrgWithUser(dbHolder.current, "fmt-saved");
    await dbHolder.current.insert(userPreferences).values({
      userId: org.userId,
      dateFormat: "MM/DD/YYYY",
      numberFormat: "us",
    });
    expect(await getUserFormatPrefs(sessionOf(org.userId))).toEqual({
      dateFormat: "MM/DD/YYYY",
      numberFormat: "us",
      timeZone: "Europe/Athens",
    });
  });

  it("uses the settings defaults when nothing is saved", async () => {
    const org = await seedOrgWithUser(dbHolder.current, "fmt-none");
    expect(await getUserFormatPrefs(sessionOf(org.userId))).toEqual({
      dateFormat: "DD/MM/YYYY",
      numberFormat: "eu",
      timeZone: "Europe/Athens",
    });
  });

  it("falls back to the defaults and UTC when the lookup fails", async () => {
    const saved = dbHolder.current;
    dbHolder.current = null as unknown as typeof saved;
    try {
      expect(await getUserFormatPrefs(sessionOf("any"))).toEqual({
        dateFormat: "DD/MM/YYYY",
        numberFormat: "eu",
        timeZone: "UTC",
      });
    } finally {
      dbHolder.current = saved;
    }
  });
});
