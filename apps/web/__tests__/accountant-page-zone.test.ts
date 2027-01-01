import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import type { ReactElement } from "react";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, users } from "@opentab/db/schema";
import { eq } from "drizzle-orm";

const { dbHolder } = vi.hoisted(() => {
  process.env.TZ = "UTC";
  return { dbHolder: { current: null as unknown } };
});

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test", locale: "en" },
    org: {
      id: "11111111-1111-4111-8111-111111111111",
      countryCode: "GR",
      defaultCurrency: "EUR",
    },
    role: "member",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/accountant-package", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/accountant-package")>()),
  getMonthChecklist: async () => null,
  listPackages: async () => [],
  listLiveShares: async () => [],
}));
const { scorecardDay } = vi.hoisted(() => ({ scorecardDay: { value: "" } }));
vi.mock("@/lib/inbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox")>()),
  getScorecard: async (_org: string, today: string) => {
    scorecardDay.value = today;
    return null;
  },
}));
vi.mock("@/app/(app)/accountant/scorecard-section", () => ({
  ScorecardSection: () => null,
}));
vi.mock("@/lib/mailbox", () => ({ getMailboxAccountView: async () => null }));
vi.mock("@/app/(app)/accountant/user-format-prefs", () => ({
  getUserFormatPrefs: async () => ({}),
}));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/components/sync-status-notice", () => ({
  SyncStatusNotice: () => null,
}));
vi.mock("@/app/(app)/accountant/auto-refresh", () => ({
  AutoRefresh: () => null,
}));
vi.mock("@/app/(app)/accountant/build-button", () => ({
  BuildButton: () => null,
}));
vi.mock("@/app/(app)/accountant/builds-list", () => ({
  BuildsList: () => null,
}));
vi.mock("@/app/(app)/accountant/checklist-section", () => ({
  ChecklistSection: () => null,
}));
vi.mock("@/app/(app)/accountant/period-picker", () => ({
  PeriodPicker: () => null,
}));

import AccountantPage from "@/app/(app)/accountant/page";

const ORG = "11111111-1111-4111-8111-111111111111";

/** Finds the props the page hands to the month picker. */
function pickerProps(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props && "max" in el.props) return el.props;
  const kids = el.props?.children;
  for (const kid of Array.isArray(kids) ? kids : [kids]) {
    const found = pickerProps(kid);
    if (found) return found;
  }
  return null;
}

describe("accountant page opens on the month of the user's own date", () => {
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
    await db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
  });

  // 21:30 UTC on 30 June is already 1 July in Athens, still 30 June in Los Angeles.
  const open = async (timezone: string, period?: string) => {
    await db.update(users).set({ timezone }).where(eq(users.id, "u1"));
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-06-30T21:30:00Z"),
    });
    return pickerProps(
      await AccountantPage({ searchParams: Promise.resolve({ period }) }),
    );
  };

  it("defaults to June and offers July in Athens", async () => {
    expect(await open("Europe/Athens")).toMatchObject({
      period: "2026-06",
      max: "2026-07",
    });
  });

  it("defaults to May and stops at June in Los Angeles", async () => {
    expect(await open("America/Los_Angeles")).toMatchObject({
      period: "2026-05",
      max: "2026-06",
    });
  });

  it("gives the scorecard the user's own date", async () => {
    await open("Europe/Athens");
    expect(scorecardDay.value).toBe("2026-07-01");
    await open("America/Los_Angeles");
    expect(scorecardDay.value).toBe("2026-06-30");
  });

  it("keeps a requested July in Athens but not in Los Angeles", async () => {
    expect(await open("Europe/Athens", "2026-07")).toMatchObject({
      period: "2026-07",
    });
    expect(await open("America/Los_Angeles", "2026-07")).toMatchObject({
      period: "2026-05",
    });
  });
});
