import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
  mailboxAccounts,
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
    // Stored as `code:detail numbers`: only the code leaves.
    expect(err("auth:101")).toBe("auth");
    expect(err("auth:101,102")).toBe("auth");
    expect(err("credentials_removed")).toBe("credentials_removed");
    expect(err(":101")).toBe("error");
    expect(err("Timeout: key=abc")).toBe("error");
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
    const [account] = await db
      .insert(mailboxAccounts)
      .values({
        orgId: ORG_A,
        preset: "custom",
        host: "imap.example.test",
        port: 993,
        username: "box-user",
        passwordEncrypted: "encrypted-secret",
      })
      .returning({ id: mailboxAccounts.id });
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
        connector: `mailbox:${account.id}`,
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
    for (const s of ["CURSOR-SECRET", "host.test", account.id, "auth_failed"]) {
      expect(text).not.toContain(s);
    }
  });

  it("does not count a disconnected myDATA connector, and counts it again when connected", async () => {
    // Org B has a myDATA row but no credential: it is not connected.
    const off = await run(ORG_B);
    expect(off.connectors).toEqual([]);
    expect(off.summary.configured).toBe(0);
    expect(off.meta.lastSynced).toBeNull();
    expect(off.meta.caveats.map((c: any) => c.code)).toEqual(["no_connectors"]);

    const [cred] = await db
      .insert(countryIntegrationCredentials)
      .values({
        orgId: ORG_B,
        countryCode: "GR",
        kind: "mydata",
        configJson: {},
      })
      .returning();
    const on = await run(ORG_B);
    expect(
      on.connectors.map((c: any) => [c.kind, c.state, c.lastError]),
    ).toEqual([
      ["mydata_received", "never_synced", null],
      ["mydata_transmitted", "error", "auth_failed"],
    ]);
    expect(on.meta.lastSynced).toBe("2026-07-15T08:00:00.000Z");

    await db
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.id, cred.id));
    const removed = await run(ORG_B);
    expect(removed.connectors).toEqual([]);
    expect(removed.meta.caveats.map((c: any) => c.code)).toEqual([
      "no_connectors",
    ]);
  });

  it("keeps the code before the colon of a stored error and gives each state a text", async () => {
    await db
      .update(connectorSyncStates)
      .set({ lastError: "auth:101,102" })
      .where(
        and(
          eq(connectorSyncStates.orgId, ORG_A),
          eq(connectorSyncStates.connector, "mydata:received"),
        ),
      );
    const out = await run();
    const byKind = Object.fromEntries(
      out.connectors.map((c: any) => [c.kind, c]),
    );
    expect(byKind.mydata_received.lastError).toBe("auth");
    expect(byKind.mailbox.note).toMatch(/does not mean every document arrived/);
    expect(byKind.mydata_received.note).toMatch(/failed/);
    expect(byKind.mydata_transmitted.note).toMatch(/not completed a run/);
  });

  it("adds the never_synced caveat when a listed connector never ran", async () => {
    // Org B: connected, received ran, transmitted has no row.
    await db
      .update(countryIntegrationCredentials)
      .set({ isActive: true })
      .where(eq(countryIntegrationCredentials.orgId, ORG_B));
    await db
      .update(connectorSyncStates)
      .set({ connector: "mydata:received" })
      .where(eq(connectorSyncStates.orgId, ORG_B));
    const out = await run(ORG_B);
    expect(out.connectors.map((c: any) => [c.kind, c.state])).toEqual([
      ["mydata_received", "error"],
      ["mydata_transmitted", "never_synced"],
    ]);
    expect(out.meta.caveats.map((c: any) => c.code)).toContain("never_synced");
  });

  describe("a mailbox account", () => {
    const caveatCodes = (out: Record<string, any>) =>
      out.meta.caveats.map((c: any) => c.code);

    /** Org B with no sync rows and no credentials, then one mailbox account. */
    async function resetOrgB(withAccount: boolean) {
      await db
        .delete(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, ORG_B));
      await db
        .delete(countryIntegrationCredentials)
        .where(eq(countryIntegrationCredentials.orgId, ORG_B));
      await db.delete(mailboxAccounts).where(eq(mailboxAccounts.orgId, ORG_B));
      if (!withAccount) return null;
      const [account] = await db
        .insert(mailboxAccounts)
        .values({
          orgId: ORG_B,
          preset: "custom",
          host: "imap.example.test",
          port: 993,
          username: "box-user",
          passwordEncrypted: "encrypted-secret",
        })
        .returning({ id: mailboxAccounts.id });
      return account.id;
    }

    afterAll(async () => {
      await resetOrgB(false);
    });

    it("is listed as never_synced when it has no sync row, and nothing else leaks", async () => {
      const id = await resetOrgB(true);
      const out = await run(ORG_B);
      expect(out.connectors).toEqual([
        expect.objectContaining({
          kind: "mailbox",
          state: "never_synced",
          lastSuccessAt: null,
          lastStartedAt: null,
          hoursSinceSuccess: null,
        }),
      ]);
      expect(out.summary).toMatchObject({
        configured: 1,
        neverSynced: 1,
        oldestSuccess: null,
      });
      expect(caveatCodes(out)).toEqual(["never_synced"]);
      const text = JSON.stringify(out);
      for (const secret of [id, "imap.example.test", "box-user"]) {
        expect(text).not.toContain(secret);
      }
    });

    it("is listed once with its real state when it has a sync row", async () => {
      const id = await resetOrgB(true);
      await db.insert(connectorSyncStates).values({
        orgId: ORG_B,
        connector: `mailbox:${id}`,
        lastSuccessAt: new Date("2026-07-15T10:00:00Z"),
      });
      const out = await run(ORG_B);
      expect(out.connectors.map((c: any) => [c.kind, c.state])).toEqual([
        ["mailbox", "ok"],
      ]);
      expect(caveatCodes(out)).toEqual([]);
    });

    it("adds the never_synced caveat next to a myDATA connector that has run", async () => {
      await resetOrgB(false);
      await db.insert(countryIntegrationCredentials).values({
        orgId: ORG_B,
        countryCode: "GR",
        kind: "mydata",
        configJson: {},
      });
      await db.insert(connectorSyncStates).values(
        ["mydata:received", "mydata:transmitted"].map((connector) => ({
          orgId: ORG_B,
          connector,
          lastSuccessAt: new Date("2026-07-15T10:00:00Z"),
        })),
      );
      expect(caveatCodes(await run(ORG_B))).toEqual([]);
      await db.insert(mailboxAccounts).values({
        orgId: ORG_B,
        preset: "custom",
        host: "imap.example.test",
        port: 993,
        username: "box-user",
        passwordEncrypted: "encrypted-secret",
      });
      const out = await run(ORG_B);
      expect(out.connectors.map((c: any) => [c.kind, c.state])).toEqual([
        ["mailbox", "never_synced"],
        ["mydata_received", "ok"],
        ["mydata_transmitted", "ok"],
      ]);
      expect(caveatCodes(out)).toEqual(["never_synced"]);
    });

    it("never lists a leftover row of a deleted mailbox as a second line", async () => {
      const id = await resetOrgB(true);
      const orphans = Array.from({ length: 25 }, (_, i) => ({
        orgId: ORG_B,
        connector: `mailbox:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        lastSuccessAt: new Date("2026-07-15T08:00:00Z"),
        lastError: "auth_failed",
      }));
      await db.insert(connectorSyncStates).values(orphans);
      const none = await run(ORG_B);
      expect(none.connectors.map((c: any) => [c.kind, c.state])).toEqual([
        ["mailbox", "never_synced"],
      ]);
      expect(caveatCodes(none)).toEqual(["never_synced"]);

      await db.insert(connectorSyncStates).values({
        orgId: ORG_B,
        connector: `mailbox:${id}`,
        lastSuccessAt: new Date("2026-07-15T10:00:00Z"),
      });
      const own = await run(ORG_B);
      expect(own.connectors.map((c: any) => [c.kind, c.state])).toEqual([
        ["mailbox", "ok"],
      ]);
      expect(caveatCodes(own)).toEqual([]);
      expect(own.meta.lastSynced).toBe("2026-07-15T10:00:00.000Z");

      await db.delete(mailboxAccounts).where(eq(mailboxAccounts.orgId, ORG_B));
      const gone = await run(ORG_B);
      expect(gone.connectors).toEqual([]);
      expect(caveatCodes(gone)).toEqual(["no_connectors"]);
    });

    it("is not shown to another organisation", async () => {
      await resetOrgB(true);
      await db.delete(mailboxAccounts).where(eq(mailboxAccounts.orgId, ORG_A));
      await db
        .delete(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, ORG_A));
      await db
        .delete(countryIntegrationCredentials)
        .where(eq(countryIntegrationCredentials.orgId, ORG_A));
      const out = await run(ORG_A);
      expect(out.connectors).toEqual([]);
      expect(caveatCodes(out)).toEqual(["no_connectors"]);
    });
  });
});
