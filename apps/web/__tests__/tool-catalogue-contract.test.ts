import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import { SALE } from "./helpers/sale-rows";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";
import { setSharedDb } from "./helpers/shared-db-mock";
import { sourceRecord } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

// Tools that use the inbox module read the global db, so it is replaced
// by the PGlite database the other tools get through their context.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);

// Ingesting a record locks, converts currency and queues jobs; none of that
// is under test, so the lock, rates and queue are stubbed.
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

import { ingestSourceRecord } from "@/lib/inbox";
import { catalogueTools, runCatalogueTool } from "./helpers/tool-catalogue-db";
import type { z } from "zod";
import { testOrg } from "@opentab/db/test-utils";

const ORG_EMPTY = "44444444-4444-4444-8444-444444444444";
const SYNCED_AT = "2026-07-14T12:00:00.000Z";

/**
 * Tools whose figures come only from what was entered in OpenTab, so a
 * missing sync is not a gap they have to warn about.
 */
const NO_SYNC_DATA = new Set([
  "get_revenue_summary",
  "list_top_clients",
  "list_unpaid_invoices",
  "get_expense_breakdown",
  // Gives figures only for a VAT-registered business; the empty org has none.
  "get_vat_position",
]);

/**
 * Tools that return no named rows: connector status and totals only. Their
 * isolation is covered by their own tests (the figures differ per org).
 */
const NO_OWN_ROWS = new Set([
  "get_sync_status",
  "get_vat_position",
  "get_revenue_summary",
  "get_expense_breakdown",
  "get_tax_set_aside",
]);

const TABLES = [
  "document",
  "contact",
  "inbox_item",
  "connector_sync_state",
  "organisation",
];

type Out = Record<string, any>;

describe("tool catalogue contract", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  /** Ids and marker names that belong to one organisation each. */
  const own = {
    a: { ids: new Set<string>(), names: ["MARKER-ALPHA"] },
    b: { ids: new Set<string>(), names: ["MARKER-BRAVO"] },
  };

  const countRows = async () => {
    const counts: Record<string, number> = {};
    for (const t of TABLES) {
      const r = await db.execute(
        sql.raw(`select count(*)::int as n from "${t}"`),
      );
      counts[t] = (r.rows[0] as { n: number }).n;
    }
    return counts;
  };

  async function seed(
    orgId: string,
    key: "a" | "b",
    marker: string,
    synced: boolean,
  ) {
    const client = await addContact(db, orgId, `${marker} Client`);
    own[key].ids.add(client);
    own[key].ids.add(
      await addInvoice(db, {
        orgId,
        contactId: client,
        contactName: `${marker} Client`,
        issueDate: "2026-07-01",
        dueDate: "2026-07-10",
        status: SALE.SENT,
        total: "124.00",
        subtotal: "100.00",
        taxAmount: "24.00",
      }),
    );
    own[key].ids.add(
      (
        await seedBill(db, orgId, {
          contactName: `${marker} Supplier`,
          expenseDate: "2026-07-05",
        })
      ).id,
    );
    own[key].ids.add(
      (
        await seedBill(db, orgId, {
          contactName: `${marker} Old Supplier`,
          expenseDate: "2026-06-05",
        })
      ).id,
    );
    await ingestSourceRecord(
      orgId,
      sourceRecord({
        counterpartyName: `${marker} Source`,
        issueDate: "2026-07-03",
      }),
    );
    for (const t of ["document", "contact", "inbox_item"]) {
      const r = await db.execute(
        sql.raw(`select id from "${t}" where org_id = '${orgId}'`),
      );
      for (const row of r.rows as { id: string }[]) own[key].ids.add(row.id);
    }
    if (!synced) return;
    await db.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: { apiKey: "SECRET-KEY" },
    });
    await db.insert(connectorSyncStates).values({
      orgId,
      connector: "mydata:received",
      cursorJson: { token: "CURSOR-SECRET" },
      lastStartedAt: new Date(SYNCED_AT),
      lastSuccessAt: new Date(SYNCED_AT),
      lastCountsJson: { fetched: 3 },
    });
  }

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    setSharedDb(db);
    await db
      .insert(organisations)
      .values(testOrg({ id: ORG_EMPTY, name: "Empty", slug: "empty" }));
    await seed(ORG_A, "a", "MARKER-ALPHA", true);
    await seed(ORG_B, "b", "MARKER-BRAVO", false);
  });

  afterAll(async () => {
    await teardown();
  });

  it("registers tools with unique snake_case names", () => {
    expect(catalogueTools.length).toBeGreaterThanOrEqual(10);
    const names = catalogueTools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/);
  });

  it.each(catalogueTools.map((t) => [t.name, t] as const))(
    "%s has a description, schemas, and read-only effect",
    (_name, tool) => {
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThanOrEqual(40);
      expect(tool.input.safeParse({}).success).toBe(true);
      expect(Object.keys((tool.output as z.ZodObject).shape)).toContain("meta");
      expect(tool.effect).toBe("read");
      expect(tool.risk).toBe("R0");
    },
  );

  it.each(catalogueTools.map((t) => [t.name, t] as const))(
    "%s runs on an empty and a seeded organisation, within its schema",
    async (_name, tool) => {
      const before = await countRows();
      for (const org of [ORG_EMPTY, ORG_A, ORG_B]) {
        const out = (await runCatalogueTool(
          tool.name,
          ctxFor(db, org),
          {},
        )) as Out;
        expect(tool.output.safeParse(out).success).toBe(true);
        // A collection source (such as "invoices") stands for many rows, so
        // only row-level sources can be compared with the count.
        const rowSources = out.meta.sources.filter(
          (x: Out) => !["invoices", "expenses"].includes(x.type),
        );
        expect(out.meta.sourceCount).toBeGreaterThanOrEqual(rowSources.length);
      }
      // Read-only: running every organisation changed no row.
      expect(await countRows()).toEqual(before);
    },
  );

  it.each(catalogueTools.map((t) => [t.name, t] as const))(
    "%s never returns another organisation's rows",
    async (name, tool) => {
      const outA = (await runCatalogueTool(
        tool.name,
        ctxFor(db, ORG_A),
        {},
      )) as Out;
      const outB = (await runCatalogueTool(
        tool.name,
        ctxFor(db, ORG_B),
        {},
      )) as Out;
      const outEmpty = (await runCatalogueTool(
        tool.name,
        ctxFor(db, ORG_EMPTY),
        {},
      )) as Out;
      const text = {
        a: JSON.stringify(outA),
        b: JSON.stringify(outB),
        empty: JSON.stringify(outEmpty),
      };
      for (const [seen, foreign] of [
        ["a", "b"],
        ["b", "a"],
        ["empty", "a"],
        ["empty", "b"],
      ] as const) {
        for (const id of own[foreign].ids) expect(text[seen]).not.toContain(id);
        for (const name of own[foreign].names) {
          expect(text[seen]).not.toContain(name);
        }
      }
      // Control: the tool does return the caller's own rows, so the checks
      // above are not passing only because the output is empty.
      if (!NO_OWN_ROWS.has(name)) {
        for (const key of ["a", "b"] as const) {
          const mine = [...own[key].ids, ...own[key].names];
          expect(mine.some((m) => text[key].includes(m))).toBe(true);
        }
      }
      expect(text.a).not.toContain(ORG_B);
      expect(text.b).not.toContain(ORG_A);
      for (const t of Object.values(text)) {
        expect(t).not.toContain("SECRET");
      }
      // Every source the tool names belongs to the caller.
      const rowIds = (o: Out) =>
        o.meta.sources
          .filter((x: Out) => !["invoices", "expenses"].includes(x.type))
          .map((x: Out) => x.id);
      for (const id of rowIds(outA)) expect(own.a.ids).toContain(id);
      for (const id of rowIds(outB)) expect(own.b.ids).toContain(id);
      expect(rowIds(outEmpty)).toEqual([]);
    },
  );

  it.each(catalogueTools.map((t) => [t.name, t] as const))(
    "%s reports the last sync, or says why there is none",
    async (name, tool) => {
      const synced = (await runCatalogueTool(
        tool.name,
        ctxFor(db, ORG_A),
        {},
      )) as Out;
      expect(synced.meta.lastSynced).toBe(SYNCED_AT);
      const empty = (await runCatalogueTool(
        tool.name,
        ctxFor(db, ORG_EMPTY),
        {},
      )) as Out;
      expect(empty.meta.lastSynced).toBeNull();
      if (NO_SYNC_DATA.has(name)) return;
      const codes = empty.meta.caveats.map((c: Out) => c.code);
      expect(
        codes.includes("no_connectors") || codes.includes("never_synced"),
      ).toBe(true);
    },
  );
});
