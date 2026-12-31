import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { createTranslator } from "next-intl";
import en from "../messages/en.json";
import { seedOrg } from "./helpers/documents-fixtures";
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
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
  getFormatter: async () => ({
    dateTime: (d: Date, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", o).format(d),
  }),
}));

import { matchView } from "@/app/(app)/expenses/match-view";
import type { Difference } from "@/lib/documents";

describe("matchView difference lines", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let expenseId: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(db(), `view-${randomUUID()}`);
    expenseId = (await seedBill(db(), orgId)).id;
  });
  afterAll(async () => teardown());

  const review = (
    differences: Difference[],
    extra: Record<string, unknown> = {},
  ) =>
    ({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "expense", id: expenseId }],
      differences,
      ...extra,
    }) as never;

  // `ours` is the stored document, `theirs` what the user typed.
  it.each([
    [
      { field: "amount", ours: "124.00", theirs: "150.00" },
      "Amount: you typed €150,00, on record €124,00",
    ],
    [
      { field: "vat", ours: "24.00", theirs: "30.00" },
      "VAT: you typed €30,00, on record €24,00",
    ],
    [
      { field: "currency", ours: "EUR", theirs: "USD" },
      "Currency: you typed USD, on record EUR",
    ],
    [
      { field: "date", ours: "2026-03-10", theirs: "2026-03-12" },
      "Date: you typed Mar 12, 2026, on record Mar 10, 2026",
    ],
    [
      { field: "number", ours: "TPY12", theirs: "TPY13" },
      "Number: you typed TPY13, on record TPY12",
    ],
    [
      { field: "party", ours: "Supplier SA", theirs: "Other SA" },
      "Contact: you typed Other SA, on record Supplier SA",
    ],
  ] as [Difference, string][])(
    "prints the %j line with what was typed first",
    async (difference, line) => {
      const view = await matchView(orgId, "u1", review([difference]));
      expect(view.items[0].lines).toEqual([line]);
    },
  );

  it("writes each side's amount in its own currency when the currencies differ", async () => {
    const view = await matchView(
      orgId,
      "u1",
      review([
        { field: "currency", ours: "EUR", theirs: "USD" },
        { field: "amount", ours: "124.00", theirs: "150.00" },
      ]),
    );
    expect(view.items[0].lines).toEqual([
      "Currency: you typed USD, on record EUR",
      "Amount: you typed $150,00, on record €124,00",
    ]);
  });

  it("gives each candidate of a several review its own differences", async () => {
    const second = (await seedBill(db(), orgId)).id;
    const view = await matchView(orgId, "u1", {
      kind: "review",
      reason: "several",
      candidates: [
        { type: "expense", id: expenseId },
        { type: "expense", id: second },
      ],
      differences: [],
      each: [
        {
          target: { type: "expense", id: expenseId },
          differences: [{ field: "number", ours: "TPY12", theirs: "TPY13" }],
        },
        { target: { type: "expense", id: second }, differences: [] },
      ],
    } as never);
    expect(view.items[0].lines).toEqual([
      "Number: you typed TPY13, on record TPY12",
    ]);
    expect(view.items[1].lines).toEqual([]);
  });

  it("puts the differences of a review with no per-candidate list on the first candidate only", async () => {
    const second = (await seedBill(db(), orgId)).id;
    const view = await matchView(orgId, "u1", {
      kind: "review",
      reason: "series",
      candidates: [
        { type: "expense", id: expenseId },
        { type: "expense", id: second },
      ],
      differences: [{ field: "number", ours: "TPY12", theirs: "12" }],
    } as never);
    expect(view.items[0].lines).toEqual([
      "Number: you typed 12, on record TPY12",
    ]);
    expect(view.items[1].lines).toEqual([]);
  });

  it("shows no lines for a document that is the same", async () => {
    const view = await matchView(orgId, "u1", {
      kind: "link",
      target: { type: "expense", id: expenseId },
      via: "number_amount",
    });
    expect(view.items[0].lines).toEqual([]);
  });
});
