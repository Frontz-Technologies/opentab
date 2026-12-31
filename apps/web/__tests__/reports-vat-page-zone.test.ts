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

const { dbHolder, sessionHolder } = vi.hoisted(() => {
  process.env.TZ = "UTC";
  return {
    dbHolder: { current: null as unknown },
    sessionHolder: { vatPeriod: "quarterly" as "quarterly" | "monthly" | null },
  };
});

vi.mock("@/lib/db", () => ({
  get db() {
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
      vatPeriod: sessionHolder.vatPeriod,
    },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/app/(app)/reports/reports-tabs", () => ({
  ReportsTabs: () => null,
}));
vi.mock("@/app/(app)/reports/vat/vat-client", () => ({
  VatClient: () => null,
}));

import VatReportPage from "@/app/(app)/reports/vat/page";

const ORG = "11111111-1111-4111-8111-111111111111";

/** Finds the props the page hands to the VAT client. */
function clientProps(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props && "defaultStart" in el.props) return el.props;
  const kids = el.props?.children;
  for (const kid of Array.isArray(kids) ? kids : [kids]) {
    const found = clientProps(kid);
    if (found) return found;
  }
  return null;
}

describe("VAT page opens on the filing period of the user's own date", () => {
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
    sessionHolder.vatPeriod = "quarterly";
    await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
  });

  const open = async (now: string, timezone: string) => {
    await db.update(users).set({ timezone }).where(eq(users.id, "u1"));
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
    return clientProps(await VatReportPage());
  };

  it("moves to the next quarter once the user's date has turned", async () => {
    // 22:30 UTC on 31 March is already 1 April in Athens.
    const props = await open("2026-03-31T22:30:00Z", "Europe/Athens");
    expect(props).toMatchObject({
      defaultStart: "2026-04-01",
      defaultEnd: "2026-06-30",
      defaultPreset: "quarter",
    });
  });

  it("stays in the old quarter west of UTC at the same instant", async () => {
    const props = await open("2026-04-01T02:30:00Z", "America/Los_Angeles");
    expect(props).toMatchObject({
      defaultStart: "2026-01-01",
      defaultEnd: "2026-03-31",
    });
  });

  it("follows the month for a monthly filer", async () => {
    sessionHolder.vatPeriod = "monthly";
    const props = await open("2026-03-31T22:30:00Z", "Europe/Athens");
    expect(props).toMatchObject({
      defaultStart: "2026-04-01",
      defaultEnd: "2026-04-30",
      defaultPreset: "month",
    });
  });
});
