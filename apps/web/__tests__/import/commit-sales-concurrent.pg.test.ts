/**
 * Two runs of the same sales import file at once on a real PostgreSQL: every
 * document and every new contact is saved exactly once. Runs only with
 * TENANCY_PG=1 and DATABASE_URL naming a migrated database owned by a
 * superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { importSales, type SalesImport } from "@/lib/import/sales/run";
import type { RowResult } from "@/lib/import/core/types";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { createDb, type Db } from "@opentab/db";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const DEFAULTS = {
  issueDate: "2026-03-01",
  currencyCode: "EUR",
  __exchangeRate: "1.000000",
  quantity: "1",
  unitPrice: "10.00",
  taxRate: "0",
  itemName: "Work",
  total: "10.00",
};

function rows(
  data: Record<string, string>[],
): RowResult<Record<string, unknown>>[] {
  return data.map((d, i) => ({
    kind: "ok" as const,
    rowNumber: i + 2,
    data: { ...DEFAULTS, ...d },
    idempotencyKey: "x",
  }));
}

function fileRows(data: Record<string, string>[]): Record<string, string>[] {
  return data.map((d) => ({ ...DEFAULTS, ...d }));
}

const t = (key: string, values?: Record<string, string>) =>
  `${key} ${Object.values(values ?? {}).join(" ")}`;

/** 3 numbered invoices and 1 row without a number, all of 2 new clients. */
function fileData(): Record<string, string>[] {
  return [
    { invoiceNumber: "CC-1", contactName: "Client One" },
    { invoiceNumber: "CC-2", contactName: "Client Two" },
    { invoiceNumber: "CC-3", contactName: "Client One" },
    { contactName: "Client Two" },
  ];
}

describe.skipIf(!enabled)("sales import race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  let handleA: ReturnType<typeof createDb>;
  let handleB: ReturnType<typeof createDb>;
  const org = randomUUID();

  /** One transaction as opentab_app inside the organisation. */
  async function asApp<T>(
    handle: ReturnType<typeof createDb>,
    fn: (tx: Db) => Promise<T>,
  ): Promise<T> {
    return handle.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });
  }

  interface Gate {
    /** Called with the pid of the held session once the first write landed. */
    written: (pid: number) => void;
    /** Resolves once the test lets the first transaction commit. */
    wait: () => Promise<void>;
  }

  /**
   * The `db` importSales takes: reads and transactions both run as
   * opentab_app inside the organisation on `handle`. With a `gate`, the first
   * transaction stays open after its first writeSale, holding its locks.
   */
  function appDb(handle: ReturnType<typeof createDb>, gate?: Gate): Db {
    let calls = 0;
    return {
      transaction: (fn: (tx: Db) => Promise<unknown>) =>
        asApp(handle, async (tx) => {
          const result = await fn(tx);
          calls += 1;
          if (gate !== undefined && calls === 1) {
            gate.written(
              await backendPid(
                tx as unknown as Parameters<typeof backendPid>[0],
              ),
            );
            await gate.wait();
          }
          return result;
        }),
      select: (...args: Parameters<Db["select"]>) =>
        asApp(handle, async (tx) => await tx.select(...args)),
    } as unknown as Db;
  }

  function input(data: Record<string, string>[]): SalesImport {
    return {
      orgId: org,
      kind: "invoice",
      rows: rows(data),
      fileRows: fileRows(data),
      createContacts: true,
      pricesIncludeTax: false,
      t,
    };
  }

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    handleA = createDb(process.env.DATABASE_URL!, { max: 4 });
    handleB = createDb(process.env.DATABASE_URL!, { max: 4 });
    await owner.$client.unsafe(
      `insert into organisation (id, name, slug) values ('${org}', 'Sales Race', 'x-${org}')`,
    );
  });
  afterAll(async () => {
    for (const table of [
      "document_link",
      "document_line_tax",
      "document_line",
      "document",
      "contact_identifier",
      "contact",
    ]) {
      await owner.$client.unsafe(
        `delete from ${table} where org_id = '${org}'`,
      );
    }
    await owner.$client.unsafe(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
    await handleA.$client.end();
    await handleB.$client.end();
  });

  it("saves each document and each contact once when the same file runs twice at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let pid!: number;
    let written!: () => void;
    const held = new Promise<void>((r) => (written = r));
    const dbA = appDb(handleA, {
      written: (p) => {
        pid = p;
        written();
      },
      wait: () => gate,
    });
    const dbB = appDb(handleB);
    const data = fileData();
    const runA = importSales(dbA, input(data));
    await held;
    const runB = importSales(dbB, input(data));
    // The second run must be waiting on the first one's locks before it commits.
    await vi.waitFor(
      async () => expect(await waitingBehind(owner, pid)).toBeGreaterThan(0),
      { timeout: 10_000, interval: 50 },
    );
    release();
    const [a, b] = await Promise.all([runA, runB]);
    expect(a.failed).toBe(0);
    expect(a.stoppedAtRow).toBeNull();
    expect(b.failed).toBe(0);
    expect(b.stoppedAtRow).toBeNull();
    expect(a.created + b.created).toBe(4);
    const docs = await owner.$client.unsafe(
      `select id from document where org_id = '${org}'`,
    );
    expect(docs).toHaveLength(4);
    const saved = await owner.$client.unsafe(
      `select id from contact where org_id = '${org}'`,
    );
    expect(saved).toHaveLength(2);
  });

  it("a third run of the same file afterwards creates nothing and skips all four", async () => {
    const res = await importSales(appDb(handleB), input(fileData()));
    expect(res.created).toBe(0);
    expect(res.skippedDup).toBe(4);
    expect(res.failed).toBe(0);
    expect(res.stoppedAtRow).toBeNull();
  });
});
