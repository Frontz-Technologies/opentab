import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { buildContext } from "@/lib/capabilities";
import type { Db } from "@opentab/db";

const base = {
  principal: { orgId: "o", userId: "u", role: "owner" as const, demo: false },
  countryCode: "GR",
  baseCurrency: "EUR",
  timeZone: "Europe/Athens",
  locale: "en",
  db: {} as Db,
};

describe("buildContext", () => {
  it("defaults to the web user and no key", () => {
    const ctx = buildContext(base);
    expect(ctx).toMatchObject({
      actor: { kind: "user" },
      channel: "web",
      approvalMode: null,
      approvalId: null,
      idempotencyKey: null,
      traceId: null,
    });
  });
});
