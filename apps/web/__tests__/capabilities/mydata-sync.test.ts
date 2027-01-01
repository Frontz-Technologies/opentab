import { randomBytes } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import {
  activities,
  auditEvents,
  connectorSyncStates,
  countryIntegrationCredentials,
  organisations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { seedOrg } from "../helpers/documents-fixtures";
import { seedSaleDocument } from "../helpers/sale-document-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";
import { QueueUnavailableError } from "@/lib/jobs/deadline";

// The myDATA sync controls: who may use them, what they write, and that none of
// them can reach the tax authority.

const { m } = vi.hoisted(() => ({
  m: { enqueue: vi.fn(), client: vi.fn() },
}));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs", async () => ({
  enqueueIntegrationSync: m.enqueue,
  enqueueSourceRead: vi.fn(),
  QueueUnavailableError: (await import("@/lib/jobs/deadline"))
    .QueueUnavailableError,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: m.client,
}));

process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("hex");
const { encryptMydataKey } = await import("@/lib/country");
const { markRunStarted } =
  await import("@/lib/country/providers/gr/integrations/mydata/inbound/sync-state");

const CUTOFF = "2026-03-01";

let db: Db;
let teardown: () => Promise<void>;

async function connect(orgId: string) {
  await db.insert(countryIntegrationCredentials).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    configJson: {
      aadeUserId: "user1",
      subscriptionKey: encryptMydataKey("fictional-key"),
      environment: "sandbox",
    },
  });
}

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  m.enqueue.mockReset().mockResolvedValue({ id: "job" });
  for (const table of [
    activities,
    auditEvents,
    connectorSyncStates,
    countryIntegrationCredentials,
  ]) {
    await db.delete(table);
  }
  await connect(ORG);
});

const run = (name: Parameters<typeof execute>[0], input: unknown = {}) =>
  execute(name, input, ctxFor(db));
const reason = (result: Awaited<ReturnType<typeof run>>) =>
  result.ok ? undefined : result.error.issues?.[0]?.message;

const audits = () =>
  db.select().from(auditEvents).where(eq(auditEvents.orgId, ORG));
const stored = async (orgId: string = ORG, connector = "mydata:received") => {
  const [row] = await db
    .select()
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, connector),
      ),
    );
  return row?.cursorJson as
    { startDate: string; baselineMark: string } | undefined;
};
const setRun = (over: object) =>
  db
    .update(connectorSyncStates)
    .set(over)
    .where(eq(connectorSyncStates.orgId, ORG));

const unpaid = (orgId: string, number: string) =>
  seedSaleDocument(db as never, orgId, {
    issuer: "external",
    origin: "integration",
    integration: "mydata",
    counterpartyName: "Client",
    number,
    issueDate: "2026-02-10",
    lineNetTotal: "10.00",
    taxExclusiveTotal: "10.00",
    vatTotal: "0.00",
    taxInclusiveTotal: "10.00",
    payableTotal: "10.00",
  });

const preview = async () => {
  const result = await execute(
    "preview_mydata_mark_paid",
    { date: CUTOFF },
    ctxFor(db),
  );
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
};

const CONTROLS = [
  ["sync_mydata_now", {}],
  ["rescan_mydata", {}],
  ["set_mydata_start_date", { date: "2025-05-01" }],
  ["preview_mydata_mark_paid", { date: CUTOFF }],
  ["mark_mydata_imported_paid", { date: CUTOFF, count: 1, total: "10.00" }],
  [
    "get_mydata_batch_invoices",
    { batchId: "11111111-1111-4111-8111-111111111111", page: 1 },
  ],
  ["search_mydata_bulk_batches", {}],
] as const;

describe("who may use the controls", () => {
  it.each(CONTROLS)("%s refuses a member", async (name, input) => {
    const result = await execute(name, input, ctxFor(db, { role: "member" }));
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it.each(CONTROLS)("%s is refused without a login", async (name, input) => {
    await db.delete(countryIntegrationCredentials);
    expect(reason(await run(name, input))).toBe("no_credentials");
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("does not count another organisation's login", async () => {
    await db.delete(countryIntegrationCredentials);
    await connect(await seedOrg(db as never, "login-peer"));
    expect(reason(await run("sync_mydata_now"))).toBe("no_credentials");
  });

  it("does not count a login stored for another country", async () => {
    await db.update(countryIntegrationCredentials).set({ countryCode: "DE" });
    expect(reason(await run("sync_mydata_now"))).toBe("no_credentials");
  });

  it.each([
    ["sync_mydata_now", {}],
    ["rescan_mydata", {}],
    ["set_mydata_start_date", { date: "2025-05-01" }],
  ] as const)(
    "%s says that a stored login cannot be read",
    async (name, input) => {
      await db.update(countryIntegrationCredentials).set({ configJson: {} });
      expect(reason(await run(name, input))).toBe("login_unreadable");
      expect(m.enqueue).not.toHaveBeenCalled();
    },
  );

  const storeKey = (subscriptionKey: string) =>
    db.update(countryIntegrationCredentials).set({
      configJson: {
        aadeUserId: "user1",
        subscriptionKey,
        environment: "sandbox",
      },
    });
  // Well formed, sealed with another server's key: it fails to open here.
  const sealedElsewhere = () => {
    const [iv, tag, data] = encryptMydataKey("fictional-key").split(":");
    const other = Buffer.from(tag, "base64");
    other[0] ^= 1;
    return [iv, other.toString("base64"), data].join(":");
  };

  it.each(["sync_mydata_now", "rescan_mydata"] as const)(
    "%s tells a login that does not decrypt apart",
    async (name) => {
      await storeKey(sealedElsewhere());
      expect(reason(await run(name))).toBe("login_undecryptable");
      expect(m.enqueue).not.toHaveBeenCalled();
      const [row] = await db.select().from(countryIntegrationCredentials);
      expect(row.isActive).toBe(true);
    },
  );

  it("the login status says what is wrong with the login", async () => {
    const login = async () =>
      (await run("get_mydata_credentials_status")) as object;
    expect(await login()).toMatchObject({ data: { login: "readable" } });
    await storeKey("not-encrypted");
    expect(await login()).toMatchObject({ data: { login: "unreadable" } });
    await storeKey(sealedElsewhere());
    expect(await login()).toMatchObject({ data: { login: "undecryptable" } });
  });

  it("does not let the demo account queue a run", async () => {
    const ctx = ctxFor(db);
    const demo = { ...ctx, principal: { ...ctx.principal, demo: true } };
    for (const name of ["sync_mydata_now", "rescan_mydata"] as const) {
      expect(await execute(name, {}, demo)).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
    }
    expect(m.enqueue).not.toHaveBeenCalled();
  });
});

describe("sync_mydata_now", () => {
  it("queues one manual run and writes an audit row", async () => {
    expect(await run("sync_mydata_now")).toMatchObject({ ok: true });
    expect(m.enqueue).toHaveBeenCalledExactlyOnceWith("mydata", ORG, "manual");
    expect(await audits()).toMatchObject([
      { capability: "sync_mydata_now", outcome: "ok" },
    ]);
  });

  it.each([new QueueUnavailableError(), new Error("boom")])(
    "answers unavailable when nothing was queued: %s",
    async (error) => {
      m.enqueue.mockRejectedValue(error);
      expect(reason(await run("sync_mydata_now"))).toBe("unavailable");
    },
  );

  it("is allowed after an auth error", async () => {
    await run("set_mydata_start_date", { date: "2025-06-01" });
    await setRun({ lastError: "auth" });
    expect(await run("sync_mydata_now")).toMatchObject({ ok: true });
  });
});

describe("set_mydata_start_date", () => {
  it("saves the date for both directions, queues nothing and writes an audit row", async () => {
    const result = await run("set_mydata_start_date", { date: "2025-06-01" });
    expect(result).toMatchObject({ ok: true });
    expect((await stored())?.startDate).toBe("2025-06-01");
    expect((await stored(ORG, "mydata:transmitted"))?.startDate).toBe(
      "2025-06-01",
    );
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(await audits()).toMatchObject([
      { capability: "set_mydata_start_date", outcome: "ok" },
    ]);
  });

  it.each(["2999-01-01", "2020-12-31", "not-a-date", "2025-02-30"])(
    "refuses %s",
    async (date) => {
      expect(reason(await run("set_mydata_start_date", { date }))).toBe(
        "invalid_date",
      );
      expect(await stored()).toBeUndefined();
    },
  );

  it("accepts the company's day when UTC is still a day behind", async () => {
    const at = {
      timeZone: "Europe/Athens",
      now: () => new Date("2026-07-15T22:30:00Z"),
    };
    const set = (date: string) =>
      execute("set_mydata_start_date", { date }, ctxFor(db, at));
    expect(await set("2026-07-16")).toMatchObject({ ok: true });
    expect((await stored())?.startDate).toBe("2026-07-16");
    expect(reason(await set("2026-07-17"))).toBe("invalid_date");
  });

  it("reads the history again for an earlier date", async () => {
    await run("set_mydata_start_date", { date: "2025-06-01" });
    await setRun({
      cursorJson: { ...(await stored()), baselineMark: "400000000000099" },
    });
    await run("set_mydata_start_date", { date: "2025-01-01" });
    expect((await stored())?.baselineMark).toBe("0");
  });

  it("leaves another organisation alone", async () => {
    const other: string = await seedOrg(db as never, "sync-peer");
    await run("set_mydata_start_date", { date: "2025-09-01" });
    expect(await stored(other)).toBeUndefined();
  });
});

describe("rescan_mydata", () => {
  beforeEach(async () => {
    await run("set_mydata_start_date", { date: "2025-03-01" });
    await db.delete(auditEvents);
  });

  const moveOn = async () =>
    setRun({
      cursorJson: {
        ...(await stored()),
        baselineMark: "400000000000099",
        maxMarkSeen: "400000000000099",
      },
    });

  it("sends the baseline back, keeps the start date, queues and audits", async () => {
    await moveOn();
    expect(await run("rescan_mydata")).toMatchObject({ ok: true });
    expect(await stored()).toMatchObject({
      startDate: "2025-03-01",
      baselineMark: "0",
    });
    expect(m.enqueue).toHaveBeenCalledExactlyOnceWith("mydata", ORG, "manual");
    expect(await audits()).toMatchObject([
      { capability: "rescan_mydata", outcome: "ok" },
    ]);
  });

  it("keeps the saved date after the login moved to another environment", async () => {
    await setRun({
      cursorJson: { ...(await stored()), environment: "production" },
    });
    expect(await run("rescan_mydata")).toMatchObject({ ok: true });
    expect(await stored()).toMatchObject({
      startDate: "2025-03-01",
      baselineMark: "0",
    });
  });

  it("changes and queues nothing while a run is going", async () => {
    const before = await stored();
    await setRun({ lastStartedAt: new Date(), lastSuccessAt: null });
    expect(reason(await run("rescan_mydata"))).toBe("running");
    expect(await stored()).toEqual(before);
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("is allowed after a run that failed", async () => {
    await setRun({ lastStartedAt: new Date(), lastError: "auth" });
    expect(await run("rescan_mydata")).toMatchObject({ ok: true });
  });

  it("is refused when a run started after an earlier failed run", async () => {
    await setRun({ lastError: "auth", lastStartedAt: new Date() });
    await markRunStarted(db, ORG, "mydata:received");
    expect(reason(await run("rescan_mydata"))).toBe("running");
  });

  it("keeps the reset when the queue is down", async () => {
    await moveOn();
    m.enqueue.mockRejectedValue(new QueueUnavailableError());
    expect(reason(await run("rescan_mydata"))).toBe("unavailable");
    expect((await stored())?.baselineMark).toBe("0");
  });
});

describe("mark_mydata_imported_paid", () => {
  const paid = async () =>
    (await db.select().from(payments).where(eq(payments.orgId, ORG))).length;

  it("marks the previewed set and writes one audit row for the batch", async () => {
    await unpaid(ORG, "A-1");
    const { count, total, fingerprint } = await preview();
    const result = await execute(
      "mark_mydata_imported_paid",
      { date: CUTOFF, count, total, fingerprint },
      ctxFor(db),
    );
    expect(result).toMatchObject({ ok: true, data: { kind: "done" } });
    if (!result.ok || result.data.kind !== "done") return;
    expect(await audits()).toMatchObject([
      {
        capability: "mark_mydata_imported_paid",
        outcome: "ok",
        entityId: result.data.batchId,
      },
    ]);
    const invoices = await execute(
      "get_mydata_batch_invoices",
      { batchId: result.data.batchId, page: 1 },
      ctxFor(db),
    );
    expect(invoices).toMatchObject({ ok: true, data: { total: 1 } });
    expect(await run("search_mydata_bulk_batches")).toMatchObject({
      ok: true,
      data: { batches: [{ batchId: result.data.batchId, count: 1 }] },
    });
  });

  it("writes nothing when the set changed, and answers with the new one", async () => {
    await unpaid(ORG, "B-1");
    const seen = await preview();
    await unpaid(ORG, "B-2");
    const before = await paid();
    const result = await execute(
      "mark_mydata_imported_paid",
      {
        date: CUTOFF,
        count: seen.count,
        total: seen.total,
        fingerprint: seen.fingerprint,
      },
      ctxFor(db),
    );
    expect(result).toMatchObject({
      ok: true,
      data: { kind: "changed", preview: { count: seen.count + 1 } },
    });
    expect(await paid()).toBe(before);
  });

  it.each(["2026-07-16", "2026-02-30", "not-a-date"])(
    "refuses the date %s",
    async (date) => {
      expect(reason(await run("preview_mydata_mark_paid", { date }))).toBe(
        "invalid_date",
      );
    },
  );

  it("does not list another organisation's batch", async () => {
    const other = await seedOrg(db as never, "batch-peer");
    const batchId = "22222222-2222-4222-8222-222222222222";
    await db.insert(activities).values({
      orgId: other,
      entityType: ENTITY_TYPE.IMPORT,
      entityId: batchId,
      userId: ctxFor(db).principal.userId,
      type: ACTIVITY_TYPE.MYDATA_BULK_PAID,
      payload: { count: 1, total: "10.00", cutoff: CUTOFF },
    });
    expect(await run("search_mydata_bulk_batches")).toMatchObject({
      ok: true,
      data: { batches: [] },
    });
    expect(
      await run("get_mydata_batch_invoices", { batchId, page: 1 }),
    ).toMatchObject({ ok: true, data: { invoices: [], total: 0 } });
  });
});

it("builds no client for the tax authority", async () => {
  await run("sync_mydata_now");
  await run("set_mydata_start_date", { date: "2025-06-01" });
  await run("rescan_mydata");
  await preview();
  expect(m.client).not.toHaveBeenCalled();
});
