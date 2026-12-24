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

  it("uses the saved zone, the country default for UTC, then UTC", () => {
    expect(
      buildContext({ ...base, timeZone: "Europe/Athens" }).org.timeZone,
    ).toBe("Europe/Athens");
    expect(
      buildContext({
        ...base,
        timeZone: "UTC",
        defaultTimeZone: "Europe/Athens",
      }).org.timeZone,
    ).toBe("Europe/Athens");
    expect(buildContext({ ...base, timeZone: "Nope/Zone" }).org.timeZone).toBe(
      "UTC",
    );
    expect(buildContext(base).org.timeZone).toBe("UTC");
  });
});
