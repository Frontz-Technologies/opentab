import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { getRevenue } from "@/lib/reports/queries";
import { asApp } from "../books/writer-fixtures";
import { credits, put } from "./doc-put";
import { createOrg } from "./seed-business";

// 500 credits on one void invoice, no table statistics (no ANALYZE here). The void invoice
// is 100.00 and the credits add up to 50.00 (500 x 0.10), so it is not covered: neither it
// nor any of its credits counts. Revenue is 0 with count 0, and the reader must stay fast.

const S = new Date("2026-01-01T00:00:00Z");
const E = new Date("2026-12-31T00:00:00Z");
const BOUND_MS = 2000;

describe("500 credits on one void invoice", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    orgId = (await createOrg(db, "many-credits", true)).orgId;
    const inv = await put(db, orgId, {
      kind: "invoice",
      status: "void",
      net: 10000,
    });
    for (let i = 0; i < 500; i++) {
      const cn = await put(db, orgId, { kind: "credit_note", net: 10 });
      await credits(db, orgId, cn, inv, 10);
    }
  }, 240_000);
  afterAll(async () => teardown());

  it("revenue is 0 and answers within the bound", async () => {
    const t0 = Date.now();
    const r = await asApp(db, orgId, (tx) => getRevenue(orgId, S, E, tx));
    const ms = Date.now() - t0;
    expect(r).toEqual({ total: 0, count: 0 });
    expect(ms, `${ms} ms`).toBeLessThan(BOUND_MS);
  }, 120_000);
});
