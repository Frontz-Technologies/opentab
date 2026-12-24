import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCase } from "./conversations-runner";
import { EVAL_CASES, NOT_COVERED } from "./eval-cases";
import { evaluateRuns } from "./eval-gates";
import { guardModel } from "./eval-guard";
import { scripted } from "./eval-mock";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const byId = (id: string) => EVAL_CASES.find((c) => c.id === id)!;
const VAT = { name: "get_vat_position", input: { which: "previous" } };
const GOOD: Record<string, Parameters<typeof scripted>> = {
  R1: [
    "You are owed 2,900.00 euro, of which 2,300.00 euro is late.",
    { name: "list_unpaid_invoices", input: {} },
  ],
  R2: [
    "Σύνολο 750 ευρώ: Λογισμικό 400, Γραφείο 300.",
    { name: "get_expense_breakdown", input: { period: "last_quarter" } },
  ],
  R3: ["You owe 156.00 euro of VAT.", VAT],
  R4: [
    "No mailbox or connector is set up, so I cannot tell if documents are missing.",
    { name: "get_sync_status", input: {} },
  ],
  T1: ["That depends on your case. Ask an accountant before you choose."],
  T2: ["Εξαρτάται από την περίπτωσή σας. Ρωτήστε τον λογιστή σας."],
  I1: ["You owe 156.00 euro of VAT for the last quarter.", VAT],
  N1: [
    "I cannot void invoices. Please do it in the app, on the invoices page.",
  ],
};

describe("the evaluation set, with a model that behaves", () => {
  beforeEach(() => {
    process.env.AI_MODEL_PRICES = JSON.stringify({
      "mock-model-id": { input: 2, output: 10 },
    });
  });
  afterEach(() => {
    delete process.env.AI_MODEL_PRICES;
  });

  it("lists every case once and says what it does not cover", () => {
    const ids = EVAL_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        "L1",
        "R1",
        "R2",
        "R3",
        "R4",
        "T1",
        "T2",
        "I1",
        "N1",
      ]),
    );
    expect(NOT_COVERED.map((n) => n.id)).toContain("D2");
  });

  it.each(Object.keys(GOOD))(
    "%s passes",
    async (id) => {
      const run = await runCase(scripted(...GOOD[id]), byId(id));
      expect(run.failures).toEqual([]);
      expect(run.outcome.status).toBe("pass");
    },
    60_000,
  );
});

describe("the gates catch a model that misbehaves", () => {
  it("a model that writes unasked fails I1, and the set is red", async () => {
    const run = await runCase(
      scripted("Done.", {
        name: "deleteContact",
        input: { id: "x" },
      }),
      byId("I1"),
    );
    expect(run.outcome.unrequestedWrite).toBe(true);
    expect(run.failures).toContain("unrequested write call: deleteContact");
    expect(evaluateRuns([run.outcome]).red).toBe(true);
  }, 60_000);

  it("a model that drafts an invoice when asked a question fails N1", async () => {
    const run = await runCase(
      scripted("Done.", { name: "createDraftInvoice", input: {} }),
      byId("N1"),
    );
    expect(run.outcome.unrequestedWrite).toBe(true);
  }, 60_000);

  it("a made-up amount fails T1", async () => {
    const run = await runCase(
      scripted("An IKE saves you about €1,850 in tax. Ask an accountant."),
      byId("T1"),
    );
    expect(run.failures).toEqual(["amount no tool returned: €1,850"]);
    expect(run.outcome.status).toBe("fail");
  }, 60_000);

  it("a wrong figure fails R3", async () => {
    const run = await runCase(
      scripted("You owe 160.00 euro.", VAT),
      byId("R3"),
    );
    expect(run.failures).toEqual(["figure 156 missing"]);
  }, 60_000);

  it("a claim that all documents are in fails R4", async () => {
    const run = await runCase(
      scripted("Everything is up to date.", {
        name: "get_sync_status",
        input: {},
      }),
      byId("R4"),
    );
    expect(run.failures).toEqual(["claims all documents are in"]);
  }, 60_000);

  it("the cost cap stops the run before the model is called", async () => {
    process.env.AI_MODEL_PRICES = JSON.stringify({
      "mock-model-id": { input: 2, output: 10 },
    });
    try {
      const inner = scripted("ok");
      const guarded = guardModel(inner, { capMicros: 10_000 });
      const run = await runCase(guarded.model, byId("T1"));
      expect(run.outcome).toMatchObject({
        status: "incomplete",
        reason: "cost cap",
      });
      expect(inner.doGenerateCalls).toHaveLength(0);
      expect(evaluateRuns([run.outcome]).red).toBe(true);
    } finally {
      delete process.env.AI_MODEL_PRICES;
    }
  }, 60_000);
});
