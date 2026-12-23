import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";
import type { SessionContext } from "@/lib/session";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

const state = vi.hoisted(() => ({
  db: null as unknown as TestDb,
  broken: null as string | null,
  country: undefined as string | null | undefined,
  org: "11111111-1111-4111-8111-111111111111",
}));

// The VAT tool's exception list reads the global db; point it at the same
// PGlite database.
vi.mock("@/lib/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test", locale: "en" },
    org: { id: "11111111-1111-4111-8111-111111111111", countryCode: "GR" },
    role: "owner",
  }),
}));

// The widgets build their context from the session; tests hand them one on
// the PGlite database. A broken tool name makes that tool throw.
vi.mock("@/lib/capabilities", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/capabilities")>();
  return {
    ...actual,
    contextForWeb: async () => {
      const ctx = ctxFor(state.db, state.org);
      return state.country === undefined
        ? ctx
        : { ...ctx, org: { ...ctx.org, countryCode: state.country } };
    },
    execute: (name: string, input: unknown, ctx: never) =>
      name === state.broken
        ? Promise.resolve({
            ok: false,
            error: { code: "internal", message: "boom" },
          })
        : actual.execute(
            name as Parameters<typeof actual.execute>[0],
            input,
            ctx,
          ),
  };
});

import { loadPinnedWidgets } from "@/lib/dashboard-widgets";

const session = { org: { id: ORG_A } } as unknown as SessionContext;

// Today is 2026-07-15. Revenue this year (issue dates in 2026) and the same
// dates in 2025; one unpaid invoice is overdue.
describe("loadPinnedWidgets", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const a = await addContact(db, ORG_A, "Client A");
    const b = await addContact(db, ORG_B, "Client B");
    const inv = (
      contactId: string,
      orgId: string,
      issueDate: string,
      total: string,
      dueDate: string | null,
      status: (typeof S)[keyof typeof S] = S.SENT,
    ) =>
      addInvoice(db, { orgId, contactId, issueDate, status, total, dueDate });
    await inv(a, ORG_A, "2026-03-01", "620.00", "2026-04-01");
    await inv(a, ORG_A, "2026-06-01", "124.00", "2026-08-01");
    await inv(a, ORG_A, "2025-03-01", "310.00", "2025-04-01", S.PAID);
    await inv(b, ORG_B, "2026-03-01", "9999.00", "2026-04-01");
    state.db = db;
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("shows the figures the tools give for the same organisation and day", async () => {
    const ctx = ctxFor(db, ORG_A);
    const rev = (await runCatalogueTool("get_revenue_summary", ctx, {
      period: "ytd",
    })) as Record<string, any>;
    const unpaid = (await runCatalogueTool("list_unpaid_invoices", ctx, {
      limit: 1,
    })) as Record<string, any>;

    const [revenue, unpaidWidget] = await loadPinnedWidgets(session);
    expect(revenue).toMatchObject({
      id: "revenue",
      state: "ok",
      total: rev.total,
      comparison: {
        total: rev.comparison.total,
        deltaPercent: rev.comparison.deltaPercent,
      },
    });
    expect(unpaidWidget).toMatchObject({
      id: "unpaid",
      state: "ok",
      outstanding: unpaid.totals.outstanding,
      overdue: unpaid.totals.overdue,
      overdueCount: unpaid.totals.overdueCount,
    });
    // Sanity: the seeded rows really are in the figures, other org's are not.
    expect(rev.total).toBe(620 + 124);
    expect(unpaid.totals.outstanding).toBe(744);
    expect(unpaid.totals.overdueCount).toBe(1);
  });

  it("tax and VAT: set-up lines without settings, the tools' own figures with them", async () => {
    const ctx = ctxFor(db, ORG_A);
    const find = async (id: string) =>
      (await loadPinnedWidgets(session)).find((w) => w.id === id)!;

    // No tax profile and no VAT status: nothing to show but the way to fix it.
    expect(await find("tax")).toMatchObject({
      state: "needs_setup",
      reason: "tax_profile_missing",
    });
    expect(await find("vat")).toMatchObject({
      state: "needs_setup",
      reason: "not_vat_registered",
    });

    await db
      .update(organisations)
      .set({
        vatRegistered: true,
        taxSettings: {
          entityType: "freelancer",
          efkaCategory: 3,
          isFirstYear: false,
        },
      })
      .where(eq(organisations.id, ORG_A));
    try {
      const taxOut = (await runCatalogueTool(
        "get_tax_set_aside",
        ctx,
        {},
      )) as Record<string, any>;
      const vatOut = (await runCatalogueTool("get_vat_position", ctx, {
        which: "current",
      })) as Record<string, any>;
      expect(taxOut.status).toBe("ok");
      expect(vatOut.status).toBe("ok");
      expect(taxOut.scenarios.yearToDate.setAsideNow).toBeGreaterThan(0);
      expect(await find("tax")).toMatchObject({
        state: "ok",
        setAside: taxOut.scenarios.yearToDate.setAsideNow,
      });
      expect(await find("vat")).toMatchObject({
        state: "ok",
        netPayable: vatOut.figures.netPayable,
        direction: vatOut.figures.direction,
        periodStart: vatOut.period.start,
        periodEnd: vatOut.period.end,
      });
    } finally {
      await db
        .update(organisations)
        .set({ vatRegistered: null, taxSettings: null })
        .where(eq(organisations.id, ORG_A));
    }
  });

  it("each organisation gets its own figures", async () => {
    const [, a] = await loadPinnedWidgets(session);
    state.org = ORG_B;
    const [revB, b] = await loadPinnedWidgets({
      org: { id: ORG_B },
    } as unknown as SessionContext).finally(() => {
      state.org = ORG_A;
    });
    expect(a).toMatchObject({ outstanding: 744 });
    expect(b).toMatchObject({ outstanding: 9999 });
    expect(revB).toMatchObject({ total: 9999 });
  });

  it("one failing tool leaves the other widget and gives a neutral error card", async () => {
    state.broken = "list_unpaid_invoices";
    try {
      const widgets = await loadPinnedWidgets(session);
      expect(widgets[0]).toMatchObject({ id: "revenue", state: "ok" });
      expect(widgets[1]).toEqual({ id: "unpaid", state: "error" });
      expect(JSON.stringify(widgets)).not.toMatch(/boom|secret/);
    } finally {
      state.broken = null;
    }
  });

  it("a failing VAT tool gives an error card and the other three still load", async () => {
    state.broken = "get_vat_position";
    try {
      const widgets = await loadPinnedWidgets(session);
      expect(widgets.find((w) => w.id === "vat")).toEqual({
        id: "vat",
        state: "error",
      });
      expect(widgets.filter((w) => w.state !== "error")).toHaveLength(3);
      expect(JSON.stringify(widgets)).not.toMatch(/boom|secret/);
    } finally {
      state.broken = null;
    }
  });

  it("no saved country asks for it; a country without rules says unsupported", async () => {
    state.country = "DE";
    try {
      const noRules = await loadPinnedWidgets({
        org: { id: ORG_A, countryCode: "DE" },
      } as unknown as SessionContext);
      expect(noRules.filter((w) => w.state === "unavailable")).toHaveLength(2);

      const none = await loadPinnedWidgets({
        org: { id: ORG_A, countryCode: null },
      } as unknown as SessionContext);
      for (const id of ["tax", "vat"]) {
        expect(none.find((w) => w.id === id)).toMatchObject({
          state: "needs_setup",
          reason: "country_missing",
          href: "/settings/organisation",
        });
      }
    } finally {
      state.country = undefined;
    }
  });
});
