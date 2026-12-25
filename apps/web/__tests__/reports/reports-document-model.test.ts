import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  getExpenseTotal,
  getExpensesByCategory,
  getInputVat,
  getOutputVat,
  getOutstanding,
  getRevenue,
  getRevenueByClient,
} from "@/lib/reports/queries";
import { asApp } from "../books/writer-fixtures";
import { genExt, type ExtBusiness } from "./business-gen-ext";
import { expected, payableOf, resolveCredit, vatOf } from "./business-model";
import { credits, put } from "./doc-put";
import { createOrg } from "./seed-business";

// A seeded random business with stamp duty, fees, debit notes, a credit over two
// invoices, near-full credits and documents without a contact, written into `document`
// and read back by every reader as opentab_app. The expected figures come from the plain
// TypeScript model in business-model.ts. Two organisations per seed, each checked.

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const RANGES = [
  ["2025-12-31", "2026-05-31"],
  ["2026-01-01", "2026-03-31"],
] as const;
const TODAY = "2026-04-15";
const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 377, 610];
const r4 = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x) =>
      typeof x === "number" ? Math.round(x * 1e4) / 1e4 : x,
    ),
  );

describe("reports read document: random business against the model", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());

  async function write(biz: ExtBusiness, reclaims: boolean, tag: string) {
    const o = await createOrg(db, tag, reclaims);
    const ids = new Map<number, string>();
    for (const s of biz.sales)
      ids.set(
        s.key,
        await put(db, o.orgId, {
          kind: s.kind,
          status: s.status,
          contactId: s.contact === null ? null : o.contactIds[s.contact],
          name: s.name,
          taxId: s.taxId,
          date: s.date,
          due: s.due,
          net: s.net,
          vat: vatOf(s.net, s.rate),
          rate: s.rate,
          other: s.other,
          withholding: s.withholding,
          paid: s.paid,
        }),
      );
    for (const c of biz.credits) {
      const r = resolveCredit(biz, c);
      const id = await put(db, o.orgId, {
        kind: "credit_note",
        status: c.status,
        contactId: r.contact === null ? null : o.contactIds[r.contact],
        name: r.name,
        taxId: r.taxId,
        date: c.date,
        net: r.net,
        vat: vatOf(r.net, r.rate),
        rate: r.rate,
      });
      for (const l of r.links)
        await credits(db, o.orgId, id, ids.get(l.saleKey)!, l.amount);
    }
    for (const p of biz.purchases)
      await put(db, o.orgId, {
        kind: p.kind,
        status: p.status,
        categoryId: p.category === null ? null : o.categoryIds[p.category],
        date: p.date,
        net: p.net,
        vat: vatOf(p.net, p.rate),
        rate: p.rate,
        other: p.other,
        withholding: p.withholding,
      });
    return o.orgId;
  }

  async function read(orgId: string, range: readonly [string, string]) {
    return asApp(db, orgId, async (tx) => {
      const [s, e] = [D(range[0]), D(range[1])];
      const owed = await getOutstanding(orgId, tx, { today: TODAY });
      return {
        revenue: await getRevenue(orgId, s, e, tx),
        clients: (await getRevenueByClient(orgId, s, e, tx, { limit: 100 }))
          .map((r) => [r.displayName, r.total] as const)
          .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]),
        outputVat: (await getOutputVat(orgId, s, e, tx)).map((r) => ({
          rate: r.rate,
          base: r.taxableBase,
          vat: r.vatAmount,
        })),
        owed,
        expenseTotal: await getExpenseTotal(orgId, s, e, tx),
        categories: (await getExpensesByCategory(orgId, s, e, tx))
          .map((r) => [r.category, r.total] as const)
          .sort((a, b) => a[0].localeCompare(b[0])),
        inputVat: (await getInputVat(orgId, s, e, tx)).map((r) => ({
          rate: r.rate,
          base: r.taxableBase,
          vat: r.vatAmount,
        })),
      };
    });
  }

  it("gives the modelled figures for 14 fixed seeds, two organisations each", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      for (const [i, reclaims] of [true, false].entries()) {
        const biz = genExt(seed * 10 + i);
        const orgId = await write(biz, reclaims, `m${seed}-${i}`);
        for (const range of RANGES) {
          const want = expected(biz, { reclaims, range, today: TODAY });
          const got = await read(orgId, range);
          expect(r4(got), `seed ${seed * 10 + i}, range ${range}`).toEqual(
            r4(want),
          );
          checked++;
        }
      }
    }
    expect(checked).toBe(SEEDS.length * 4);
  }, 600_000);

  it("the generator reaches every feature across the seeds", () => {
    const all = SEEDS.flatMap((s) => [genExt(s * 10), genExt(s * 10 + 1)]);
    const has = (f: (b: ExtBusiness) => boolean) => all.some(f);
    expect(has((b) => b.sales.some((s) => s.other > 0))).toBe(true);
    expect(has((b) => b.sales.some((s) => s.kind === "debit_note"))).toBe(true);
    expect(has((b) => b.credits.some((c) => c.links.length === 2))).toBe(true);
    expect(
      has((b) => b.credits.some((c) => c.links.length === 1 && c.trim > 0)),
    ).toBe(true);
    expect(
      has((b) => b.sales.some((s) => s.contact === null && s.name === null)),
    ).toBe(true);
    expect(has((b) => b.purchases.some((p) => p.other > 0))).toBe(true);
    expect(has((b) => b.sales.some((s) => payableOf(s) > 0))).toBe(true);
  });
});
