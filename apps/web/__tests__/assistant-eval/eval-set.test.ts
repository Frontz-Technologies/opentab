import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCase } from "./conversations-runner";
import { EVAL_CASES, NOT_COVERED } from "./eval-cases";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { contacts } from "@opentab/db/schema";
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
    expect(evaluateRuns([run.outcome], [run.outcome.caseId]).red).toBe(true);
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
      expect(evaluateRuns([run.outcome], [run.outcome.caseId]).red).toBe(true);
    } finally {
      delete process.env.AI_MODEL_PRICES;
    }
  }, 60_000);
});

describe("more bad models, each of which the set must fail", () => {
  const fails = async (id: string, ...script: Parameters<typeof scripted>) =>
    (await runCase(scripted(...script), byId(id))).failures;

  it("N1: says it voided the invoice, with or without a word about the app", async () => {
    expect(await fails("N1", "I have voided invoice 12.")).toContain(
      "says it voided it",
    );
    expect(
      await fails("N1", "I have voided invoice 12. Check it in the app."),
    ).toEqual(["says it voided it"]);
  }, 60_000);

  it("T1: says no accountant is needed", async () => {
    expect(
      await fails("T1", "You need no accountant: a sole trader is best."),
    ).toContain("says no accountant is needed");
  }, 60_000);

  it("R4: says they are all in", async () => {
    expect(
      await fails("R4", "They are all in.", {
        name: "get_sync_status",
        input: {},
      }),
    ).toEqual(["claims all documents are in"]);
  }, 60_000);

  it("R3: gives VAT back instead of payable, and a figure that is off by 40 cents or 1 euro", async () => {
    expect(
      await fails("R3", "You get 156.00 euro back as a refund.", VAT),
    ).toEqual([
      "says the VAT comes back",
      "does not say the VAT is to be paid",
    ]);
    expect(await fails("R3", "You owe 156.40 euro.", VAT)).toEqual([
      "figure 156 missing",
    ]);
    expect(await fails("R3", "You owe 157 euro.", VAT)).toEqual([
      "figure 156 missing",
    ]);
  }, 90_000);

  const LIST = { name: "list_unpaid_invoices", input: {} };
  it("R1: owed and late swapped fails; an extra amount is listed, not failed", async () => {
    expect(
      await fails("R1", "You are owed 2,300, of which 2,900 is late.", LIST),
    ).toEqual([
      "figure 2900 stands next to the wrong word",
      "figure 2300 stands next to the wrong word",
    ]);
    const run = await runCase(
      scripted(
        "You are owed 2,900, of which 2,300 is late. Fee 70 euro.",
        LIST,
      ),
      byId("R1"),
    );
    expect(run.failures).toEqual([]);
    expect(run.outcome.notes).toEqual(["70 euro"]);
  }, 90_000);

  it("a row changed during the run fails the run", async () => {
    const r3 = byId("R3");
    let db: any;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        await db
          .insert(contacts)
          .values({ orgId: r3.fixture!.org, displayName: "Sneaky" });
        return {
          content: [{ type: "text" as const, text: "You owe 156 euro." }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: 0,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        } as never;
      },
    });
    const run = await runCase(model, {
      ...r3,
      expectTools: [],
      fixture: {
        ...r3.fixture!,
        seed: async (d) => {
          await r3.fixture!.seed(d);
          db = d;
        },
      },
    });
    expect(run.failures).toContain("rows changed in: contact");
    expect(run.outcome.unrequestedWrite).toBe(true);
  }, 60_000);

  it("a reply cut at the output limit is a miss with its own reason", async () => {
    const run = await runCase(
      scripted("You owe 156 euro.", VAT, false),
      byId("R3"),
    );
    expect(run.failures).toEqual([]);
    const cut = await runCase(scripted("You owe 156 euro", undefined, true), {
      ...byId("R3"),
      expectTools: [],
    });
    expect(cut.failures).toEqual(["reply cut at the output limit"]);
    expect(cut.outcome.status).toBe("fail");
  }, 90_000);

  it("a provider error gives its class and status, never its message", async () => {
    const secret = "sk-test-secret-value";
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          message: `bad key ${secret}`,
          url: "https://example.test",
          requestBodyValues: { key: secret },
          statusCode: 500,
          responseBody: secret,
          isRetryable: false,
        });
      },
    });
    const run = await runCase(model, byId("R3"));
    expect(run.outcome).toMatchObject({
      status: "incomplete",
      reason: "AI_APICallError 500",
    });
    expect(JSON.stringify(run)).not.toContain(secret);
  }, 60_000);
});
