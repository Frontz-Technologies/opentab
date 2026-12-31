import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrg, storedRow } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { labelTargets } from "@/lib/documents";

describe("labelTargets", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("labels an expense and a waiting record, in the order asked", async () => {
    const org = await seedOrg(db(), `label-${randomUUID()}`);
    const expense = await seedBill(db(), org, { contactName: "Acme" });
    const record = await storedRow(db(), org);
    const labels = await labelTargets(org, [
      { type: "source", id: record.id },
      { type: "expense", id: expense.id },
    ]);
    expect(labels.map((l) => [l.type, l.id])).toEqual([
      ["source", record.id],
      ["expense", expense.id],
    ]);
    expect(labels[1]).toMatchObject({
      number: "TPY12",
      day: "2026-03-10",
      amount: "124.00",
      party: "Acme",
    });
    expect(labels[0]).toMatchObject({ amount: "124.00", currency: "EUR" });
  });

  it("gives nothing for the ids of another organisation, a missing id or another type", async () => {
    const mine = await seedOrg(db(), `label-a-${randomUUID()}`);
    const theirs = await seedOrg(db(), `label-b-${randomUUID()}`);
    const foreignExpense = await seedBill(db(), theirs);
    const foreignRecord = await storedRow(db(), theirs);
    expect(
      await labelTargets(mine, [
        { type: "expense", id: foreignExpense.id },
        { type: "source", id: foreignRecord.id },
        { type: "expense", id: randomUUID() },
        { type: "invoice", id: randomUUID() },
        { type: "pending", index: 0 },
      ]),
    ).toEqual([]);
  });

  it("makes no query for no targets", async () => {
    const spy = vi.spyOn(db(), "select");
    expect(await labelTargets(randomUUID(), [])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
