import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createExecutor, registry } from "@/lib/capabilities";
import type { Db } from "@opentab/db";
import { ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const execute = createExecutor(registry);
let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  const { setSharedDb } = await import("../helpers/shared-db-mock");
  setSharedDb(db);
});
afterAll(() => teardown());

const contact = { type: "client", classification: "business", company: "Acme" };
const product = {
  name: "Thing",
  unitPrice: 5,
  unit: "item",
  taxCategory: "standard",
};

describe("unknown fields on the agent channel", () => {
  it.each([
    ["create_contact", { ...contact, nickname: "x" }, "nickname"],
    ["create_product", { ...product, colour: "red" }, "colour"],
    ["update_product", { id: crypto.randomUUID(), price: 3 }, "price"],
    ["update_contact", { id: crypto.randomUUID(), mail: "a@b.test" }, "mail"],
    [
      "set_expense_category_active",
      { id: crypto.randomUUID(), active: true, on: 1 },
      "on",
    ],
    ["search_contacts", { query: "ab", limit: 3 }, "limit"],
  ])("%s refuses %j", async (name, input, field) => {
    const r = await execute(name, input, ctxFor(db, { channel: "agent" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("invalid_input");
    expect(r.error.issues?.[0].message).toMatch(
      new RegExp(`^Unknown field ${field}\\. Allowed fields: .+\\.$`),
    );
  });

  it("names the fields of the update, so the model can correct itself", async () => {
    const r = await execute(
      "update_product",
      { id: crypto.randomUUID(), price: 3 },
      ctxFor(db, { channel: "agent" }),
    );
    expect(!r.ok && r.error.issues?.[0].message).toContain("unitPrice");
  });

  it("takes a boolean active from an agent and text from a form", async () => {
    const r = await execute(
      "create_product",
      { ...product, active: false },
      ctxFor(db, { channel: "agent" }),
    );
    expect(r.ok && (r.data as { active: boolean }).active).toBe(false);
    const web = await execute(
      "create_product",
      { ...product, active: "on" },
      ctxFor(db),
    );
    expect(web.ok && (web.data as { active: boolean }).active).toBe(true);
  });
});
