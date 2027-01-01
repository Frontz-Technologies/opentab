import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expenseCategories, products } from "@opentab/db/schema";
import { buildContext } from "@/lib/capabilities";
import {
  ORG_A,
  ORG_B,
  setupToolDb,
  type TestDb,
} from "../helpers/tool-catalogue-db";
import { serveTools } from "../helpers/mcp-tools";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

let db: TestDb;
let teardown: () => Promise<void>;
const ids: Record<string, string> = {};

const mcp = (orgId: string) =>
  serveTools(
    buildContext({
      principal: {
        orgId,
        userId: "33333333-3333-4333-8333-333333333333",
        role: "owner",
        demo: false,
      },
      channel: "mcp",
      actor: { kind: "mcp_client", clientId: "client-1" },
      countryCode: "GR",
      baseCurrency: "EUR",
      timeZone: "Europe/Athens",
      locale: "en",
      db: db as never,
    }),
  );

beforeAll(async () => {
  ({ db, teardown } = await setupToolDb());
  const { setSharedDb } = await import("../helpers/shared-db-mock");
  setSharedDb(db);
  const rows = await db
    .insert(products)
    .values([
      { orgId: ORG_A, name: "Mine", unitPrice: "1.00" },
      { orgId: ORG_B, name: "Theirs", unitPrice: "2.00" },
    ])
    .returning();
  ids.mine = rows[0].id;
  ids.theirs = rows[1].id;
  await db.insert(expenseCategories).values([
    {
      orgId: ORG_A,
      groupCode: "rent",
      code: "a1",
      name: "Mine cat",
      sortOrder: 1,
    },
    {
      orgId: ORG_B,
      groupCode: "rent",
      code: "b1",
      name: "Theirs cat",
      sortOrder: 1,
    },
  ]);
}, 60_000);
afterAll(async () => teardown());

describe("products and categories over MCP stay in the caller's organisation (AC-1.4)", () => {
  it("searches only own rows", async () => {
    const { call } = mcp(ORG_A);
    const products = await call("search", { entity: "product", input: {} });
    expect(products.body.products.map((p: { name: string }) => p.name)).toEqual(
      ["Mine"],
    );
    const cats = await call("search", {
      entity: "expense_category",
      input: {},
    });
    expect(cats.body.categories.map((c: { name: string }) => c.name)).toEqual([
      "Mine cat",
    ]);
  });

  it("gets an own product and finds another organisation's as not found", async () => {
    const { call } = mcp(ORG_A);
    const own = await call("get", { entity: "product", id: ids.mine });
    expect(own.body.name).toBe("Mine");
    const other = await call("get", { entity: "product", id: ids.theirs });
    expect(other.res.isError).toBe(true);
    expect(other.body.error.code).toBe("not_found");
    expect(JSON.stringify(other.body)).not.toContain("Theirs");
  });
});
