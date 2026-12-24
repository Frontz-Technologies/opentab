import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { failing } = vi.hoisted(() => ({ failing: { revenue: false } }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/reports/queries", async (original) => {
  const actual = await original<typeof import("@/lib/reports/queries")>();
  const { sql } = await import("drizzle-orm");
  return {
    ...actual,
    // A real SQL error, as a broken statement would raise it.
    getRevenue: ((...args: Parameters<typeof actual.getRevenue>) =>
      failing.revenue
        ? (args[3] as { execute: (q: unknown) => Promise<unknown> }).execute(
            sql`select 1/0`,
          )
        : actual.getRevenue(...args)) as typeof actual.getRevenue,
  };
});

import { execute } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  addContact,
  addInvoice,
  ctxFor,
  INVOICE_STATUS as S,
  ORG_A,
  ORG_B,
  setupToolDb,
  type TestDb,
} from "../helpers/tool-catalogue-db";

let db: TestDb;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupToolDb());
  setSharedDb(db as never);
  for (const [org, total] of [
    [ORG_A, "100.00"],
    [ORG_B, "900.00"],
  ] as const) {
    await addInvoice(db, {
      orgId: org,
      contactId: await addContact(db, org, "C"),
      issueDate: "2026-07-10",
      status: S.SENT,
      total,
    });
  }
});
afterAll(() => teardown());

describe("dashboard capabilities", () => {
  it("is not offered to the agent or MCP", async () => {
    const calls = [
      ["get_dashboard_data", { period: "month" }],
      ["has_any_data", {}],
    ] as const;
    for (const [name, input] of calls) {
      const web = await execute(name, input, ctxFor(db, ORG_A));
      expect(web.ok, name).toBe(true);
      for (const channel of ["agent", "mcp"] as const) {
        const ctx = { ...ctxFor(db, ORG_A), channel };
        const r = await execute(name, input, ctx);
        expect(!r.ok && r.error.code, `${name} on ${channel}`).toBe(
          "unavailable",
        );
      }
    }
  });

  it("a card whose statement fails shows as unavailable and the others still load", async () => {
    failing.revenue = true;
    try {
      const r = await execute(
        "get_dashboard_data",
        { period: "all" },
        ctxFor(db, ORG_A),
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.revenue.unavailable).toBe(true);
      expect(r.data.expenses.unavailable).toBeFalsy();
      expect(r.data.outstanding.unavailable).toBeFalsy();
      const has = await execute("has_any_data", {}, ctxFor(db, ORG_A));
      expect(has.ok && has.data.hasData).toBe(true);
    } finally {
      failing.revenue = false;
    }
  });
});
