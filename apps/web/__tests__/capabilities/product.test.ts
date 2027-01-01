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
import { testOrg } from "@opentab/db/test-utils";

const OTHER = "22222222-2222-4222-8222-222222222222";
const UNKNOWN = "44444444-4444-4444-8444-444444444444";
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(products);
});

/** A form as it arrives: every field a string. */
const valid = {
  name: "Web dev",
  unitPrice: "100",
  unitCode: "HUR",
  categoryCode: "S",
  rate: "24",
  active: "true",
};

async function seed(orgId: string, name = "Seed") {
  const [r] = await db
    .insert(products)
    .values({ orgId, name, unitPrice: "10.00", unitCode: "HUR" })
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
      unitPrice: "100.000000",
      rate: "24.0000",
      active: true,
    });
  });

  it("reads an empty VAT rate as none, a missing active as true", async () => {
    const r = await execute(
      "create_product",
      { ...valid, rate: "", active: undefined },
      ctxFor(db),
    );
    const stored = await row((r as { data: { id: string } }).data.id);
    expect(stored).toMatchObject({ rate: null, active: true });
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

  it.each([
    ["E", "24"],
    ["S", "0"],
  ])("refuses category %s with a rate of %s", async (categoryCode, rate) => {
    const r = await execute(
      "create_product",
      { ...valid, categoryCode, rate },
      ctxFor(db),
    );
    expect(!r.ok && r.error.issues).toEqual([
      { path: "rate", message: "product_rate_category" },
    ]);
    expect(await count()).toBe(0);
  });

  it.each([
    ["unitPrice", "1.1234567"],
    ["rate", "24.555"],
  ])("refuses %s %s instead of rounding it", async (field, value) => {
    const r = await execute(
      "create_product",
      { ...valid, [field]: value },
      ctxFor(db),
    );
    expect(!r.ok && r.error.issues).toEqual([
      { path: field, message: "number_invalid" },
    ]);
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
      unitPrice: "250.000000",
    });
  });

  it("a patch keeps the fields it does not send", async () => {
    const { id } = await seed(ORG);
    await execute(
      "update_product",
      { ...valid, id, description: "Keep me", rate: "24" },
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
      unitPrice: "250.000000",
      rate: "24.0000",
      active: true,
      unitCode: "HUR",
    });
  });

  it("an empty VAT rate clears it, and a name-only patch keeps the price", async () => {
    const { id } = await seed(ORG);
    await execute("update_product", { ...valid, id, rate: "24" }, ctxFor(db));
    await execute("update_product", { id, rate: "" }, ctxFor(db));
    expect(await row(id)).toMatchObject({ rate: null });
    await execute("update_product", { id, name: "Renamed" }, ctxFor(db));
    expect(await row(id)).toMatchObject({
      name: "Renamed",
      unitPrice: "100.000000",
    });
  });

  it.each([{ categoryCode: "E" }, { rate: "0" }])(
    "refuses a patch %o that no longer fits the stored product",
    async (patch) => {
      const { id } = await seed(ORG);
      await execute("update_product", { id, rate: "24" }, ctxFor(db));
      const r = await execute("update_product", { id, ...patch }, ctxFor(db));
      expect(!r.ok && r.error.issues).toEqual([
        { path: "rate", message: "product_rate_category" },
      ]);
      expect(await row(id)).toMatchObject({
        categoryCode: "S",
        rate: "24.0000",
      });
    },
  );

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

describe("product numbers are not coerced", () => {
  const send = (input: Record<string, unknown>) =>
    execute("create_product", input, ctxFor(db));
  const without = (key: string) => {
    const { [key]: _drop, ...rest } = valid as Record<string, unknown>;
    return rest;
  };

  it.each([
    ["null", { ...valid, rate: null }],
    ["omitted", without("rate")],
    ["empty", { ...valid, rate: "" }],
  ])("stores a %s VAT rate as NULL", async (_l, input) => {
    const r = await send(input);
    expect(r.ok).toBe(true);
    const id = (r as { data: { id: string } }).data.id;
    expect(await row(id)).toMatchObject({ rate: null });
  });

  it.each([0, "0"])("stores an explicit VAT rate %j as 0", async (rate) => {
    const r = await send({ ...valid, categoryCode: "Z", rate });
    const id = (r as { data: { id: string } }).data.id;
    expect(await row(id)).toMatchObject({ rate: "0.0000" });
  });

  it.each([
    ["null", { ...valid, unitPrice: null }],
    ["empty", { ...valid, unitPrice: "" }],
    ["false", { ...valid, unitPrice: false }],
    ["omitted", without("unitPrice")],
    ["text", { ...valid, unitPrice: "abc" }],
  ])("refuses a %s price on create", async (_l, input) => {
    const r = await send(input);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.map((i) => i.path)).toContain("unitPrice");
    expect(await count()).toBe(0);
  });

  it.each([0, "0"])("keeps an explicit price %j as 0", async (unitPrice) => {
    const r = await send({ ...valid, unitPrice });
    const id = (r as { data: { id: string } }).data.id;
    expect(await row(id)).toMatchObject({ unitPrice: "0.000000" });
  });

  it.each([null, "", false])(
    "refuses a %j price on update",
    async (unitPrice) => {
      const { id } = await seed(ORG);
      const r = await execute("update_product", { id, unitPrice }, ctxFor(db));
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(!r.ok && r.error.issues?.map((i) => i.path)).toContain(
        "unitPrice",
      );
      expect(await row(id)).toMatchObject({ unitPrice: "10.000000" });
    },
  );

  it("keeps an explicit 0 price on update", async () => {
    const { id } = await seed(ORG);
    await execute("update_product", { id, unitPrice: 0 }, ctxFor(db));
    expect(await row(id)).toMatchObject({ unitPrice: "0.000000" });
  });

  it("clears a VAT rate on null", async () => {
    const { id } = await seed(ORG);
    await db.update(products).set({ rate: "24.00" }).where(eq(products.id, id));
    await execute("update_product", { id, rate: null }, ctxFor(db));
    expect(await row(id)).toMatchObject({ rate: null });
  });
});
