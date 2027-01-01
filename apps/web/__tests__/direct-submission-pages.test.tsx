// @vitest-environment jsdom
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";

import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import en from "../messages/en.json";

// The myDATA settings page with direct submission off (the default) and on.
// Nothing is sent: no transport exists in this file.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (ns: string) => {
    const t = (key: string, values?: Record<string, unknown>) => {
      const found = ns
        .split(".")
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en);
      const text = (found as Record<string, string>)?.[key] ?? `${ns}.${key}`;
      return text.replace(/\{(\w+)\}/g, (_m, k) => String(values?.[k] ?? ""));
    };
    t.rich = t;
    return t;
  },
  getLocale: async () => "en",
}));
// Async client components cannot render here; they show no send control.
vi.mock("@/app/(app)/settings/integrations/mydata/sync-status-card", () => ({
  SyncStatusCard: () => null,
}));
const SettingsPage = (
  await import("@/app/(app)/settings/integrations/mydata/page")
).default;

let teardown: () => Promise<void>;
let orgId: string;
let seq = 0;
const db = () => dbHolder.current;

function session(org: string) {
  return {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role: "owner",
    org: {
      id: org,
      name: "Org",
      slug: "org",
      countryCode: "GR",
      defaultCurrency: "EUR",
      fiscalYearStart: 1,
      taxId: "123456789",
      taxAuthority: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      region: null,
      phone: null,
      setupCompletedSteps: [],
      isDemo: false,
    },
  };
}

const view = (node: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>,
  );
const text = () => document.body.textContent ?? "";
const m = en.integrations.mydata;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  const [org] = await db()
    .insert(organisations)
    .values(testOrg({ name: "T", slug: `pages-${++seq}`, countryCode: "GR" }))
    .returning();
  orgId = org.id;
  await db()
    .insert(countryIntegrationCredentials)
    .values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: {
        aadeUserId: "test-user",
        subscriptionKey: "test-key",
        environment: "sandbox",
      },
      isActive: true,
    });
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe.each([
  ["off", undefined],
  ["unknown value", "banana"],
])("direct submission %s", (_label, value) => {
  beforeEach(() => {
    if (value === undefined) delete process.env.EINVOICING_DIRECT_SUBMISSION;
    else vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", value);
  });

  it("settings page: says sending is off and promises no sending", async () => {
    view(await SettingsPage());
    expect(text()).toContain(m.sendingOff);
    expect(text()).not.toContain(m.aboutSendsOn);
    expect(text()).toContain(m.description);
  });
});

describe("direct submission on", () => {
  beforeEach(() => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
  });

  it("settings page: says documents are sent", async () => {
    view(await SettingsPage());
    expect(text()).not.toContain(m.sendingOff);
    expect(text()).toContain(m.aboutSendsOn);
  });
});
