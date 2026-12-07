import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { setupToolDb, ctxFor, ORG_A, ORG_B } from "./helpers/tool-catalogue-db";
import type { TestDb } from "./helpers/tool-catalogue-db";
import { runCatalogueTool } from "@/lib/tool-catalogue";
import {
  normalizeConnectorRow,
  type SyncRowInput,
} from "@/lib/tool-catalogue/tools/sync-status-rows";

const NOW = new Date("2026-07-15T12:00:00Z");
const row = (over: Partial<SyncRowInput> = {}): SyncRowInput => ({
  connector: "mydata:received",
  lastStartedAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastCountsJson: null,
  ...over,
});

describe("normalizeConnectorRow", () => {
  it("maps kinds from a fixed list and never returns a mailbox id", () => {
    expect(
      normalizeConnectorRow(row({ connector: "mailbox:abc-123" }), NOW),
    ).toMatchObject({ kind: "mailbox" });
    expect(
      JSON.stringify(
        normalizeConnectorRow(row({ connector: "mailbox:secret-host" }), NOW),
      ),
    ).not.toContain("secret-host");
    expect(
      normalizeConnectorRow(row({ connector: "other:x" }), NOW),
    ).toBeNull();
  });

  it("keeps an error code and hides any other error text", () => {
    const err = (lastError: string) =>
      normalizeConnectorRow(row({ lastError }), NOW)?.lastError;
    expect(err("auth_failed")).toBe("auth_failed");
    expect(err("Login failed for user bob@host.test: 500 at x.js:1")).toBe(
      "error",
    );
    expect(err("A".repeat(60))).toBe("error");
    expect(err("1bad")).toBe("error");
  });

  it("keeps only top-level numeric counts, at most 12", () => {
    const counts: Record<string, unknown> = {
      fetched: 4,
      nested: { a: 1 },
      text: "x",
      "bad key!": 3,
      inf: Infinity,
      list: [1],
    };
    for (let i = 0; i < 20; i++) counts[`k${"a".repeat(i + 1)}`] = i;
    const out = normalizeConnectorRow(row({ lastCountsJson: counts }), NOW)!;
    expect(out.counts.fetched).toBe(4);
    expect(Object.keys(out.counts).length).toBeLessThanOrEqual(12);
    for (const k of ["nested", "text", "bad key!", "inf", "list"]) {
      expect(out.counts).not.toHaveProperty(k);
    }
    expect(
      normalizeConnectorRow(row({ lastCountsJson: [1, 2] }), NOW)!.counts,
    ).toEqual({});
  });

  it("derives state and hours", () => {
    const ok = normalizeConnectorRow(
      row({ lastSuccessAt: new Date("2026-07-15T09:30:00Z") }),
      NOW,
    )!;
    expect(ok).toMatchObject({ state: "ok", hoursSinceSuccess: 2.5 });
    expect(normalizeConnectorRow(row(), NOW)!.state).toBe("never_synced");
    const future = normalizeConnectorRow(
      row({ lastSuccessAt: new Date("2026-07-16T00:00:00Z") }),
      NOW,
    )!;
    expect(future.hoursSinceSuccess).toBe(0);
  });
});

describe("get_sync_status", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const run = (org = ORG_A) =>
    runCatalogueTool("get_sync_status", ctxFor(db, org), {}) as Promise<
      Record<string, any>
    >;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("says nothing is configured when there are no rows or credentials", async () => {
    const out = await run();
    expect(out.connectors).toEqual([]);
    expect(out.summary).toMatchObject({ configured: 0, oldestSuccess: null });
    expect(out.meta.caveats.map((c: any) => c.code)).toEqual(["no_connectors"]);
  });

  it("lists a configured connector that never ran as never_synced", async () => {
    await db.insert(countryIntegrationCredentials).values({
      orgId: ORG_A,
      countryCode: "GR",
      kind: "mydata",
      configJson: { apiKey: "SECRET-KEY" },
    });
    const out = await run();
    expect(out.connectors.map((c: any) => [c.kind, c.state])).toEqual([
      ["mydata_received", "never_synced"],
      ["mydata_transmitted", "never_synced"],
    ]);
    expect(out.summary.neverSynced).toBe(2);
    expect(JSON.stringify(out)).not.toContain("SECRET-KEY");
  });

  it("shows the safe subset of the rows and nothing from another org", async () => {
    await db.insert(connectorSyncStates).values([
      {
        orgId: ORG_A,
        connector: "mydata:received",
        cursorJson: { token: "CURSOR-SECRET" },
        lastStartedAt: new Date("2026-07-15T11:00:00Z"),
        lastSuccessAt: new Date("2026-07-14T12:00:00Z"),
        lastError: "Timeout talking to https://host.test/?key=abc",
        lastCountsJson: { fetched: 7, detail: { x: 1 }, note: "hi" },
      },
      {
        orgId: ORG_A,
        connector: "mailbox:box-1",
        lastSuccessAt: new Date("2026-07-15T10:00:00Z"),
        lastCountsJson: { messages: 3 },
      },
      {
        orgId: ORG_B,
        connector: "mydata:transmitted",
        lastSuccessAt: new Date("2026-07-15T08:00:00Z"),
        lastError: "auth_failed",
      },
    ]);
    const out = await run();
    const byKind = Object.fromEntries(
      out.connectors.map((c: any) => [c.kind, c]),
    );
    expect(byKind.mydata_received).toMatchObject({
      state: "error",
      lastError: "error",
      hoursSinceSuccess: 24,
      counts: { fetched: 7 },
    });
    // A run that started after the last success is visible as such.
    expect(
      byKind.mydata_received.lastStartedAt >
        byKind.mydata_received.lastSuccessAt,
    ).toBe(true);
    expect(byKind.mailbox).toMatchObject({
      state: "ok",
      counts: { messages: 3 },
    });
    expect(byKind.mydata_transmitted).toMatchObject({ state: "never_synced" });
    expect(out.summary).toMatchObject({
      configured: 3,
      withErrors: 1,
      neverSynced: 1,
      oldestSuccess: "2026-07-14T12:00:00.000Z",
    });
    expect(out.meta.lastSynced).toBe("2026-07-14T12:00:00.000Z");
    expect(out.meta.caveats.map((c: any) => c.code)).toContain("sync_error");
    const text = JSON.stringify(out);
    for (const s of ["CURSOR-SECRET", "host.test", "box-1", "auth_failed"]) {
      expect(text).not.toContain(s);
    }
  });

  it("shows another org its own failing connector code", async () => {
    const out = await run(ORG_B);
    expect(out.connectors).toHaveLength(1);
    expect(out.connectors[0]).toMatchObject({
      kind: "mydata_transmitted",
      state: "error",
      lastError: "auth_failed",
    });
  });
});
