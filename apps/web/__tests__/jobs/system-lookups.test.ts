import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { fxRateCache } from "@opentab/db/schema";
import { seedOrg } from "../helpers/documents-fixtures";
import { seedMailboxAccount } from "../helpers/mailbox-sync";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => dbHolder.current,
}));

import { system } from "@/lib/tenancy/system";

let teardown: () => Promise<void> | void;

const rateRow = (date: string) => ({
  date,
  fromCurrency: "USD",
  toCurrency: "EUR",
  rate: "1.100000000",
  source: "test",
});
const rateRows = () => dbHolder.current.select().from(fxRateCache);

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown?.();
});

describe("system lookups", () => {
  it("are named statements: none hands out a database handle", () => {
    expect(Object.keys(system).sort()).toEqual([
      "claimDueOutboxRows",
      "deleteOutboxRow",
      "enabledMailboxes",
      "insertFxRates",
      "markOutboxRowFailed",
      "pruneFxRates",
      "withBackupSnapshot",
    ]);
  });

  it("insertFxRates stores a rate once", async () => {
    await system.insertFxRates([rateRow("2026-01-02")]);
    await system.insertFxRates([rateRow("2026-01-02")]);
    expect(await rateRows()).toHaveLength(1);
  });

  it("pruneFxRates deletes only rows before the cutoff", async () => {
    await dbHolder.current.delete(fxRateCache);
    await system.insertFxRates([rateRow("2025-12-31"), rateRow("2026-01-01")]);
    await system.pruneFxRates("2026-01-01");
    expect((await rateRows()).map((r) => r.date)).toEqual(["2026-01-01"]);
  });

  it("enabledMailboxes returns the routing keys of enabled mailboxes only", async () => {
    const db = dbHolder.current;
    const on = await seedOrg(db, "sys-on");
    const off = await seedOrg(db, "sys-off");
    const mailbox = await seedMailboxAccount(db, on, { enabled: true });
    await seedMailboxAccount(db, off, { enabled: false });
    const rows = await system.enabledMailboxes();
    expect(rows).toEqual([{ orgId: on, id: mailbox.id }]);
    expect(Object.keys(rows[0]).sort()).toEqual(["id", "orgId"]);
  });
});
