import type { Actor } from "@/lib/capabilities/core/context";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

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

const range = { startDate: "2026-07-01", endDate: "2026-07-31" };

describe("report capabilities", () => {
  it("a P&L holds only the caller's organisation", async () => {
    const r = await execute("get_pnl_report", range, ctxFor(db, ORG_A));
    expect(r.ok && r.data.revenue.total).toBe(100);
    const csv = await execute("export_pnl_csv", range, ctxFor(db, ORG_B));
    expect(csv.ok && csv.data.csv).toContain("900");
  });

  it("is not offered to the agent or MCP", async () => {
    const calls = [
      ["get_pnl_report", range],
      ["get_vat_report", range],
      ["export_pnl_csv", range],
      ["resolve_report_period", { preset: "month" }],
    ] as const;
    for (const [name, input] of calls) {
      const web = await execute(name, input, ctxFor(db, ORG_A));
      expect(web.ok || web.error.code !== "unavailable", name).toBe(true);
      for (const channel of ["agent", "mcp"] as const) {
        // The actor that belongs to the channel, so the surface is what refuses.
        const actor: Actor =
          channel === "agent"
            ? { kind: "agent", threadId: null }
            : { kind: "mcp_client", clientId: "client-1" };
        const ctx = { ...ctxFor(db, ORG_A), channel, actor };
        const r = await execute(name, input, ctx);
        expect(!r.ok && r.error.code, `${name} on ${channel}`).toBe(
          "unavailable",
        );
      }
    }
  });

  it("a bad date is invalid input, not a throw", async () => {
    const r = await execute(
      "get_pnl_report",
      { startDate: "July", endDate: "2026-07-31" },
      ctxFor(db, ORG_A),
    );
    expect(!r.ok && r.error.code).toBe("invalid_input");
  });

  it("a country without a VAT report refuses it, and the P&L still works", async () => {
    const ctx = ctxFor(db, ORG_A);
    const zz = { ...ctx, org: { ...ctx.org, countryCode: "ZZ" } };
    const vat = await execute("get_vat_report", range, zz);
    expect(!vat.ok && vat.error.code).toBe("invalid_state");
    expect((await execute("get_pnl_report", range, zz)).ok).toBe(true);
    const gr = await execute("get_vat_report", range, ctx);
    expect(gr.ok).toBe(true);
  });
});
