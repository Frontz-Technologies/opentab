import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrg } from "./helpers/documents-fixtures";
import { page } from "./helpers/mydata-sync-fixtures";

const { dbHolder, link } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  link: vi.fn(async () => undefined),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy", async (orig) => ({
  ...(await orig<typeof import("@/lib/tenancy")>()),
  inOrg: (_id: unknown, fn: (db: unknown) => unknown) => fn(dbHolder.current),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credit-links",
  () => ({ linkStoredCredits: link }),
);
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({
    loadMydataConfig: vi.fn(async () => ({
      aadeUserId: "user1",
      subscriptionKey: "key",
      environment: "production",
    })),
  }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<typeof import("@opentab/country-gr/mydata")>()),
  requestPage: async () => page([]),
}));

const { runMydataSync } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/sync");
let teardown: () => Promise<void>;
beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});

it("a sync run ends with the step that links stored credit notes", async () => {
  const orgId = await seedOrg(dbHolder.current as never, "link-step");
  await runMydataSync(orgId, { trigger: "manual" });
  expect(link).toHaveBeenCalledTimes(1);
  expect(link.mock.calls[0]).toContain(orgId);
});
