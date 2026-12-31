import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { purchasesOf } from "./helpers/purchase-view";

// The old sale tables: deleted with their code right after the switch (#817).
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { connectorSyncStates, inboxItems, documents } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, page, token } from "./helpers/mydata-sync-fixtures";

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    received: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { accountKeyFor, emptyCursor } = await import(`${base}/cursor`);
const { rescanHistory } = await import(`${base}/start-date`);
const { readSyncState, MYDATA_CONNECTOR } = await import(`${base}/sync-state`);

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const YEAR = new Date().getUTCFullYear();
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const db = () => dbHolder.current;

type Dir = "received" | "transmitted";
const connector = (dir: Dir) => MYDATA_CONNECTOR[dir];
const mock = (dir: Dir) => m[dir];

const eventRecord = (n: number) => ({
  list: "paymentMethods" as const,
  index: 0,
  mark: mark(n),
  paths: ["paymentMethodDetails[0].type"],
  reasons: [null],
});
const doc = (n: number) =>
  invoice(mark(n), { counterpartVat: "987654321" }) as ReturnType<
    typeof invoice
  >;
const rejected = (n: number | null, extra: object = {}) => ({
  list: "invoices" as const,
  index: 0,
  mark: n === null ? null : mark(n),
  paths: ["invoiceDetails[0].vatAmount"],
  reasons: ["decimals" as const],
  ...extra,
});
const sync = (trigger: "schedule" | "manual" = "schedule") =>
  runMydataSync(orgId, { trigger });
const storedDocs = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const finalRows = async (dir: Dir) =>
  dir === "received"
    ? (await purchasesOf(db(), orgId)).length
    : (await db().select().from(documents).where(eq(documents.orgId, orgId)))
        .length;
const cursorOf = async (dir: Dir) =>
  (await readSyncState(db(), orgId, connector(dir)))?.rawCursor as Record<
    string,
    unknown
  >;
async function countsOf(dir: Dir) {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, connector(dir)),
      ),
    );
  return row?.c as Record<string, unknown>;
}
/** The cursor an account had before `replayFrom` existed. */
async function seedLegacyCursor(dir: Dir, baseline: string) {
  const { replayFrom: _unused, ...legacy } = {
    ...emptyCursor(
      `${YEAR}-01-01`,
      "production",
      accountKeyFor("user1", "production"),
      3,
    ),
    baselineMark: baseline,
    maxMarkSeen: baseline,
  };
  await db()
    .insert(connectorSyncStates)
    .values({ orgId, connector: connector(dir), cursorJson: legacy });
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `replay-${++slug}`);
  for (const f of [m.received, m.transmitted]) {
    f.mockReset();
    f.mockResolvedValue(page([]));
  }
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
  delete process.env.MYDATA_SANDBOX_WRITE;
});

describe.each(["received", "transmitted"] as const)(
  "skipped records are read again (%s)",
  (dir) => {
    it("Sync now reads a skipped record again; a scheduled run does not, and stored rows are untouched", async () => {
      mock(dir).mockResolvedValueOnce(
        page([doc(1)], { rejected: [rejected(2)] }),
      );
      const first = await sync();
      expect(first.status).toBe("partial");
      expect(await finalRows(dir)).toBe(1);
      const cursor = await cursorOf(dir);
      expect(cursor.replayFrom).toBe(mark(2));
      const stored = (await storedDocs()).find(
        (r) => r.externalRef === mark(1),
      );

      // A scheduled run keeps reading from the baseline.
      mock(dir).mockClear();
      await sync("schedule");
      expect(mock(dir).mock.calls[0]![2].mark).toBe(cursor.baselineMark);

      // Sync now starts just below the skipped MARK; the record is valid now.
      mock(dir).mockClear();
      mock(dir).mockResolvedValueOnce(page([doc(1), doc(2)]));
      const manual = await sync("manual");
      expect(mock(dir).mock.calls[0]![2].mark).toBe(
        (BigInt(mark(2)) - BigInt(1)).toString(),
      );
      expect(manual.status).toBe("completed");
      expect(await finalRows(dir)).toBe(2);
      expect((await cursorOf(dir)).replayFrom).toBeNull();
      const after = await storedDocs();
      expect(after.find((r) => r.id === stored!.id)).toEqual(stored);

      // Twice more: still one row per MARK.
      for (let i = 0; i < 2; i++) {
        mock(dir).mockResolvedValueOnce(page([doc(1), doc(2)]));
        await sync("manual");
      }
      expect(await storedDocs()).toHaveLength(2);
      expect(await finalRows(dir)).toBe(2);
    });

    it("a record that stays invalid keeps the replay point and never blocks the rest", async () => {
      mock(dir).mockResolvedValueOnce(
        page([doc(1)], { rejected: [rejected(2)] }),
      );
      await sync();
      mock(dir).mockResolvedValueOnce(
        page([doc(1), doc(3)], { rejected: [rejected(2)] }),
      );
      const r = await sync("manual");
      expect(r.status).toBe("partial");
      expect((await cursorOf(dir)).replayFrom).toBe(mark(2));
      // Two good ones, and the one that shows as unreadable.
      expect((await storedDocs()).map((r) => r.reviewReason).sort()).toEqual([
        "invalid_source",
        null,
        null,
      ]);
    });

    it("a skipped record issued before the start date is counted as before start, not unreadable", async () => {
      mock(dir).mockResolvedValueOnce(
        page([doc(1)], {
          rejected: [rejected(2, { issueDate: `${YEAR - 1}-12-31` })],
        }),
      );
      const r = await sync();
      expect(r.status).toBe("completed");
      const counts = await countsOf(dir);
      expect(counts.rejectedTotal).toBe(0);
      expect(counts.beforeStart).toBe(1);
      expect((await cursorOf(dir)).replayFrom).toBeNull();
    });

    it("a cursor from before replayFrom existed reads the history once, from zero", async () => {
      await seedLegacyCursor(dir, mark(50));
      expect((await cursorOf(dir)).replayFrom).toBeUndefined();
      mock(dir).mockResolvedValueOnce(page([doc(1)]));
      await sync("schedule");
      expect(mock(dir).mock.calls[0]![2].mark).toBe("0");
      expect((await cursorOf(dir)).replayFrom).toBeNull();

      // The next run starts from the baseline, not from zero again.
      mock(dir).mockClear();
      await sync("schedule");
      expect(mock(dir).mock.calls[0]![2].mark).not.toBe("0");
    });

    it("one Sync now clears the replay point when the baseline was held at zero", async () => {
      mock(dir).mockResolvedValueOnce(
        page([doc(1)], { rejected: [rejected(null), rejected(2)] }),
      );
      await sync();
      const held = await cursorOf(dir);
      expect(held.baselineMark).toBe("0");
      expect(held.replayFrom).toBe(mark(2));

      mock(dir).mockClear();
      mock(dir).mockResolvedValueOnce(page([doc(1), doc(2)]));
      const manual = await sync("manual");
      expect(mock(dir).mock.calls[0]![2].mark).toBe("0");
      expect(manual.status).toBe("completed");
      expect((await cursorOf(dir)).replayFrom).toBeNull();
    });

    it("Sync now in the middle of a chain keeps a given-up MARK the chain has passed", async () => {
      await db()
        .insert(connectorSyncStates)
        .values({
          orgId,
          connector: connector(dir),
          cursorJson: {
            ...emptyCursor(
              `${YEAR}-01-01`,
              "production",
              accountKeyFor("user1", "production"),
              3,
            ),
            continuation: {
              ...token(1),
              savedAt: new Date().toISOString(),
            },
            attempts: { [mark(2)]: 5 },
          },
        });
      mock(dir).mockResolvedValueOnce(page([doc(3)]));
      await sync("manual");
      expect((await cursorOf(dir)).replayFrom).toBe(mark(2));

      mock(dir).mockClear();
      mock(dir).mockResolvedValueOnce(page([doc(2), doc(3)]));
      await sync("manual");
      expect(mock(dir).mock.calls[0]![2].mark).toBe(
        (BigInt(mark(2)) - BigInt(1)).toString(),
      );
    });

    it("a rejected record without a MARK never starts the catch-up again", async () => {
      mock(dir).mockResolvedValueOnce(page([doc(1)]));
      await sync();
      const baseline = (await cursorOf(dir)).baselineMark;
      mock(dir).mockResolvedValueOnce(page([], { rejected: [rejected(null)] }));
      await sync();
      expect((await cursorOf(dir)).replayFrom).toBeNull();
      mock(dir).mockClear();
      await sync();
      expect(mock(dir).mock.calls[0]![2].mark).toBe(baseline);
    });
  },
);

describe("replay point details", () => {
  it("a skipped record issued on the start date is unreadable, not before start", async () => {
    m.received.mockResolvedValueOnce(
      page([doc(1)], {
        rejected: [rejected(2, { issueDate: `${YEAR}-01-01` })],
      }),
    );
    const r = await sync();
    expect(r.status).toBe("partial");
    expect((await countsOf("received")).rejectedTotal).toBe(1);
    expect((await cursorOf("received")).replayFrom).toBe(mark(2));
  });

  it("a skipped cancellation sets a replay point", async () => {
    m.received.mockResolvedValueOnce(
      page([doc(1)], {
        rejected: [{ ...rejected(2), list: "cancelledInvoices" as const }],
      }),
    );
    await sync();
    expect((await cursorOf("received")).replayFrom).toBe(mark(2));
  });

  it("an unreadable event record does not set a replay point", async () => {
    m.received.mockResolvedValueOnce(
      page([doc(1)], { rejected: [eventRecord(2)] }),
    );
    await sync();
    expect((await cursorOf("received")).replayFrom).toBeNull();
  });

  it("reading the history again clears the replay point", async () => {
    m.received.mockResolvedValueOnce(
      page([doc(1)], { rejected: [rejected(2)] }),
    );
    await sync();
    expect((await cursorOf("received")).replayFrom).toBe(mark(2));
    expect(await rescanHistory(db(), orgId)).toEqual({ ok: true });
    const cursor = await cursorOf("received");
    expect(cursor.replayFrom).toBeNull();
    expect(cursor.baselineMark).toBe("0");
  });
});
