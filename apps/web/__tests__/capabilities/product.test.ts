import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { organisations, products } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const UNKNOWN = "44444444-4444-4444-8444-444444444444";
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values({
    id: OTHER,
    name: "Other",
    slug: "other",
    defaultCurrency: "EUR",
  });
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(products);
});

/** A form as it arrives: every field a string. */
const valid = {
  name: "Web dev",
  unitPrice: "100",
  unit: "hour",
  taxCategory: "standard",
  vatRate: "24",
  active: "true",
};

async function seed(orgId: string, name = "Seed") {
  const [r] = await db
    .insert(products)
    .values({ orgId, name, unitPrice: "10.00", unit: "hour" })
    .returning();
  return r;
}

async function row(id: string) {
  const [found] = await db.select().from(products).where(eq(products.id, id));
  return found;
}

const count = async () => (await db.select().from(products)).length;

describe("create_product", () => {
  it("stores the product in the caller's org with fixed decimals", async () => {
    const r = await execute("create_product", valid, ctxFor(db));
    expect(r.ok).toBe(true);
    const id = (r as { data: { id: string } }).data.id;
    expect(await row(id)).toMatchObject({
      orgId: ORG,
      unitPrice: "100.00",
      vatRate: "24.00",
      active: true,
    });
  });

  it("reads an empty VAT rate as none, a missing active as true", async () => {
    const r = await execute(
      "create_product",
      { ...valid, vatRate: "", active: undefined },
      ctxFor(db),
    );
    const stored = await row((r as { data: { id: string } }).data.id);
    expect(stored).toMatchObject({ vatRate: null, active: true });
    const off = await execute(
      "create_product",
      { ...valid, active: "false" },
      ctxFor(db),
    );
    expect((await row((off as { data: { id: string } }).data.id)).active).toBe(
      false,
    );
  });

  it("rejects a negative price", async () => {
    const r = await execute(
      "create_product",
      { ...valid, unitPrice: "-1" },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.map((i) => i.path)).toContain("unitPrice");
    expect(await count()).toBe(0);
  });

  it("is forbidden for an accountant and writes nothing", async () => {
    const r = await execute(
      "create_product",
      valid,
      ctxFor(db, { role: "accountant" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await count()).toBe(0);
  });
});

describe("update_product", () => {
  it("changes the name and the price", async () => {
    const { id } = await seed(ORG);
    const r = await execute(
      "update_product",
      { ...valid, id, unitPrice: "250" },
      ctxFor(db),
    );
    expect(r).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toMatchObject({
      name: "Web dev",
      unitPrice: "250.00",
    });
  });

  it("a patch keeps the fields it does not send", async () => {
    const { id } = await seed(ORG);
    await execute(
      "update_product",
      { ...valid, id, description: "Keep me", vatRate: "24" },
      ctxFor(db),
    );
    const r = await execute(
      "update_product",
      { id, unitPrice: "250" },
      ctxFor(db),
    );
    expect(r).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toMatchObject({
      name: "Web dev",
      description: "Keep me",
      unitPrice: "250.00",
      vatRate: "24.00",
      active: true,
      unit: "hour",
    });
  });

  it("an empty VAT rate clears it, and a name-only patch keeps the price", async () => {
    const { id } = await seed(ORG);
    await execute(
      "update_product",
      { ...valid, id, vatRate: "24" },
      ctxFor(db),
    );
    await execute("update_product", { id, vatRate: "" }, ctxFor(db));
    expect(await row(id)).toMatchObject({ vatRate: null });
    await execute("update_product", { id, name: "Renamed" }, ctxFor(db));
    expect(await row(id)).toMatchObject({
      name: "Renamed",
      unitPrice: "100.00",
    });
  });

  it("does not find another org's product, and leaves it", async () => {
    const { id } = await seed(OTHER, "Other product");
    const r = await execute("update_product", { ...valid, id }, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await row(id)).toMatchObject({ name: "Other product" });
  });

  it("does not find an unknown id", async () => {
    const r = await execute(
      "update_product",
      { ...valid, id: UNKNOWN },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("delete_product", () => {
  it("removes the row", async () => {
    const { id } = await seed(ORG);
    const r = await execute("delete_product", { id }, ctxFor(db));
    expect(r).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toBeUndefined();
  });

  it("does not find another org's product, and leaves it", async () => {
    const { id } = await seed(OTHER);
    const r = await execute("delete_product", { id }, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await row(id)).toBeDefined();
  });

  it("is not offered on the agent channel", async () => {
    const { id } = await seed(ORG);
    const r = await execute(
      "delete_product",
      { id },
      ctxFor(db, { channel: "agent" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await row(id)).toBeDefined();
  });
});
