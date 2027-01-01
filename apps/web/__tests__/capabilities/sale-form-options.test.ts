import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contacts, organisations, products } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createExecutor,
  defineRegistry,
  type CapabilityOutput,
} from "@/lib/capabilities";
import {
  getSaleFormOptions,
  saleFormEntity,
} from "@/lib/capabilities/areas/sale-form";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";

const run = createExecutor(
  defineRegistry([saleFormEntity], [getSaleFormOptions]),
);

let db: Db;
let teardown: () => Promise<void>;
beforeEach(async () => {
  ({ db, teardown } = await setupDb());
});
afterEach(() => teardown());

const ask = (role: "owner" | "accountant" = "owner") =>
  run("get_sale_form_options", {}, ctxFor(db, { role }));

describe("get_sale_form_options", () => {
  it("gives the clients, the active products and the currency", async () => {
    await db.insert(contacts).values([
      { orgId: ORG, displayName: "Client", type: "client" },
      { orgId: ORG, displayName: "Both", type: "both" },
      { orgId: ORG, displayName: "Supplier", type: "supplier" },
    ]);
    await db.insert(products).values([
      { orgId: ORG, name: "Work" },
      { orgId: ORG, name: "Old", active: false },
    ]);

    const res = await ask();

    expect(res).toMatchObject({ ok: true, data: { baseCurrency: "EUR" } });
    const { data } = res as {
      data: CapabilityOutput<"get_sale_form_options">;
    };
    expect(data.contacts.map((c) => c.displayName).sort()).toEqual([
      "Both",
      "Client",
    ]);
    expect(data.products.map((p) => p.name)).toEqual(["Work"]);
    expect(data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each([
    ["DE", null, "19"],
    ["DE", false, "0"],
    ["GR", false, "0"],
  ])(
    "starts a line of %s, VAT registered %s, at %s",
    async (countryCode, vatRegistered, rate) => {
      await db
        .update(organisations)
        .set({ countryCode, vatRegistered })
        .where(eq(organisations.id, ORG));

      expect(await ask()).toMatchObject({
        ok: true,
        data: { defaultTaxRate: rate },
      });
    },
  );

  it("refuses a reader", async () => {
    expect(await ask("accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});
