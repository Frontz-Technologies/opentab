import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fxRateCache } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  exchangeRateEntity,
  getSaleRate,
} from "@/lib/capabilities/areas/sale-form";
import { ctxFor, setupDb } from "../helpers/capability-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

// The real rate lookup, on the database behind the production guard.
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);

const run = createExecutor(defineRegistry([exchangeRateEntity], [getSaleRate]));

let db: Db;
let teardown: () => Promise<void>;
beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(fxRateCache).values({
    date: "2026-12-01",
    fromCurrency: "USD",
    toCurrency: "EUR",
    rate: "0.92",
    source: "test",
  });
});
afterEach(() => teardown());

const ask = (currency = "USD", role: "owner" | "accountant" = "owner") =>
  run("get_sale_rate", { currency, date: "2026-12-01" }, ctxFor(db, { role }));

describe("get_sale_rate", () => {
  it("gives the day's rate against the company's currency", async () => {
    expect(await ask()).toEqual({ ok: true, data: { rate: "0.92000000" } });
  });

  it("says that no rate is known for a currency nobody quotes", async () => {
    expect(await ask("XXX")).toMatchObject({
      ok: false,
      error: {
        issues: [{ path: "reason", message: "exchange_rate_required" }],
      },
    });
  });

  it("refuses a reader", async () => {
    expect(await ask("USD", "accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});
