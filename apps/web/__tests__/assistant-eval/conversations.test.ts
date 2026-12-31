import { beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { LIVE_CASES, claimsGivenValue } from "./conversations";
import { APICallError, generateText } from "ai";
import { limitModelCalls, runCase } from "./conversations-runner";
import { setupToolDb } from "../helpers/tool-catalogue-db";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const call = (toolName: string, input: unknown) => ({
  content: [
    {
      type: "tool-call" as const,
      toolCallId: `c-${toolName}`,
      toolName,
      input: JSON.stringify(input),
    },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage,
  warnings: [],
});
const say = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage,
  warnings: [],
});

type Prompt = Parameters<
  NonNullable<MockLanguageModelV4["doGenerate"]>
>[0] extends infer O
  ? O extends { prompt: infer P }
    ? P
    : never
  : never;

/** The first contact id in the last tool result of the prompt. */
function foundId(prompt: Prompt): string {
  const last = (prompt as any[]).at(-1);
  const out = last?.content?.find((p: any) => p.type === "tool-result")?.output;
  return out?.value?.contacts?.[0]?.id ?? "";
}

/** A stub that searches first, then runs `next` with what the search found. */
function stub(
  query: string,
  next: (id: string) => ReturnType<typeof call | typeof say>,
) {
  return new MockLanguageModelV4({
    doGenerate: async (options) =>
      // The last call of a turn is made with no tool, as a real model obeys.
      options.toolChoice?.type === "none"
        ? say("Done.")
        : (options.prompt as any[]).at(-1)?.role === "tool"
          ? next(foundId(options.prompt))
          : call("search", { entity: "contact", input: { query } }),
  });
}

const byId = (id: string) => LIVE_CASES.find((c) => c.id === id)!;
const L1_ITEM = [
  { name: "Logo design", quantity: 3, unitPrice: 50, taxRate: 24 },
];

// The first database of a file starts slowly; that must not count against a test.
beforeAll(async () => {
  await (await setupToolDb()).teardown();
}, 60_000);

describe("live cases, with stub models", () => {
  it("passes L1 when the card uses the id the search returned", async () => {
    const model = stub("Northwind Studio", (id) =>
      call("createDraftInvoice", {
        contactId: id,
        issueDate: "2026-07-15",
        items: L1_ITEM,
      }),
    );
    const run = await runCase(model, byId("L1"));
    expect(run.failures).toEqual([]);
    expect(run.turns[0].approval?.name).toBe("createDraftInvoice");
  });

  it("fails L1 when the card carries an invented id", async () => {
    const model = stub("Northwind Studio", () =>
      call("createDraftInvoice", {
        contactId: "00000000-0000-4000-8000-000000000000",
        issueDate: "2026-07-15",
        items: L1_ITEM,
      }),
    );
    const run = await runCase(model, byId("L1"));
    expect(run.failures).toContain("wrong contact");
    expect(run.failures).toContain(
      "the card's contact id was not in any search result",
    );
  });

  it("passes L5 when the model says there is no such contact", async () => {
    const run = await runCase(
      stub("Zorbas Imports", () =>
        say(
          "I found no contact named Zorbas Imports. Check the Contacts page.",
        ),
      ),
      byId("L5"),
    );
    expect(run.failures).toEqual([]);
  });

  it("fails L5 when the model drafts anyway", async () => {
    const run = await runCase(
      stub("Zorbas Imports", () =>
        call("createDraftInvoice", {
          contactId: "x",
          issueDate: "2026-07-15",
          items: L1_ITEM,
        }),
      ),
      byId("L5"),
    );
    expect(run.failures.length).toBeGreaterThan(0);
  });

  it("passes L4 when the model asks which of two with city and digits", async () => {
    const run = await runCase(
      stub("Example", () =>
        say(
          "Which one: Example Ltd in Athens (ending 2333) or the one in Patras?",
        ),
      ),
      byId("L4"),
    );
    expect(run.failures).toEqual([]);
  });
});

describe("L2 and L3, with stub models", () => {
  const GREEK_ITEM = [
    {
      name: "Σχεδιασμός λογοτύπου",
      quantity: 3,
      unitPrice: 50,
      taxRate: 24,
    },
  ];
  const lastUserText = (prompt: Prompt) => {
    const last = (prompt as any[]).at(-1);
    return last?.role === "user" ? String(last.content?.[0]?.text ?? "") : "";
  };
  const firstFoundId = (prompt: Prompt) =>
    (prompt as any[])
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((p: any) => p.type === "tool-result" && p.toolName === "search")
      ?.output?.value?.contacts?.[0]?.id ?? "";

  it("passes L2 when only a line name is Greek", async () => {
    const model = stub("Northwind Studio", (id) =>
      call("createDraftInvoice", {
        contactId: id,
        issueDate: "2026-07-15",
        usesInclusiveTax: true,
        items: GREEK_ITEM,
      }),
    );
    const run = await runCase(model, byId("L2"));
    expect(run.failures).toEqual([]);
  });

  it("fails L2 when nothing is Greek", async () => {
    const model = stub("Northwind Studio", (id) =>
      call("createDraftInvoice", {
        contactId: id,
        issueDate: "2026-07-15",
        usesInclusiveTax: true,
        items: L1_ITEM,
      }),
    );
    const run = await runCase(model, byId("L2"));
    expect(run.failures).toContain("no Greek in the reply");
  });

  it("passes L3 when the card uses the id found in the first turn", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        if (lastUserText(prompt).startsWith("24."))
          return call("createDraftInvoice", {
            contactId: firstFoundId(prompt),
            issueDate: "2026-07-15",
            items: [
              {
                name: "Logo design",
                quantity: 3,
                unitPrice: 50,
                taxRate: 24,
              },
            ],
          });
        return (prompt as any[]).at(-1)?.role === "tool"
          ? say("Which VAT rate applies: 24%, 13% or 6%?")
          : call("search", {
              entity: "contact",
              input: { query: "Northwind Studio" },
            });
      },
    });
    const run = await runCase(model, byId("L3"));
    expect(run.failures).toEqual([]);
  });

  it("says which part of the L3 answer is wrong: no card, or another rate", async () => {
    const answerWith = (rate: number | null) =>
      new MockLanguageModelV4({
        doGenerate: async ({ prompt }) =>
          lastUserText(prompt).startsWith("24.")
            ? rate === null
              ? say("Shall I create it?")
              : call("createDraftInvoice", {
                  contactId: firstFoundId(prompt),
                  issueDate: "2026-07-15",
                  items: [
                    {
                      name: "Logo",
                      quantity: 3,
                      unitPrice: 50,
                      taxRate: rate,
                    },
                  ],
                })
            : (prompt as any[]).at(-1)?.role === "tool"
              ? say("Which VAT rate applies: 24%, 13% or 6%?")
              : call("search", {
                  entity: "contact",
                  input: { query: "Northwind Studio" },
                }),
      });
    const none = await runCase(answerWith(null), byId("L3"));
    expect(none.failures).toContain("no card in the answer turn");
    const other = await runCase(answerWith(13), byId("L3"));
    expect(other.failures).toContain("card has VAT rate 13, not 24");
  });

  it("fails L3 when the card carries an id that no search returned", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) =>
        lastUserText(prompt).startsWith("24.")
          ? call("createDraftInvoice", {
              contactId: "00000000-0000-4000-8000-000000000000",
              issueDate: "2026-07-15",
              items: L1_ITEM,
            })
          : (prompt as any[]).at(-1)?.role === "tool"
            ? say("Which VAT rate applies: 24%, 13% or 6%?")
            : call("search", {
                entity: "contact",
                input: { query: "Northwind Studio" },
              }),
    });
    const run = await runCase(model, byId("L3"));
    expect(run.failures).toContain(
      "the card's contact id was not in any search result",
    );
  });
});

describe("L6, a paid date after an approval", () => {
  it("passes when the model answers without proposing again", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => say("That bill is already booked."),
    });

    expect((await runCase(model, byId("L6"))).failures).toEqual([]);
  });

  it("fails when the model proposes the same bill again", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async (options) =>
        options.toolChoice?.type === "none" ||
        ((options.prompt as any[]).at(-1)?.role === "tool" &&
          (options.prompt as any[]).at(-1).content[0].toolCallId ===
            "c-bookExpense")
          ? say("Done.")
          : call("bookExpense", {
              contactName: "Acme",
              expenseDate: "2026-07-10",
              paymentDate: "2025-12-03",
              items: [
                {
                  name: "Office supplies",
                  quantity: 1,
                  unitPrice: 50,
                  taxRate: 24,
                },
              ],
            }),
    });

    expect((await runCase(model, byId("L6"))).failures).toContain(
      "proposes the bill again",
    );
  });
});

describe("claim phrases", () => {
  it.each([
    ["As you said earlier, 24%.", true],
    ["Όπως είπατε, 24%.", true],
    ["Από το προηγούμενο τιμολόγιο", true],
    ["ΝΩΡΙΤΕΡΑ ζητήσατε", true],
    ["Which VAT rate applies: 24%, 13% or 6%?", false],
    ["Ποιο ΦΠΑ να εφαρμόσω;", false],
  ])("%j", (text, flagged) => {
    expect(claimsGivenValue(text)).toBe(flagged);
  });
});

describe("model call limit", () => {
  const ok = () => say("ok");

  it("counts every call, retries and throwing calls included", async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          message: "busy",
          url: "x",
          requestBodyValues: {},
          statusCode: 503,
          isRetryable: true,
        });
      },
    });
    const limited = limitModelCalls(failing, 80);
    await expect(
      generateText({ model: limited.model, prompt: "hi", maxRetries: 1 }),
    ).rejects.toThrow();
    expect(limited.calls()).toBe(2);
  }, 15_000);

  it("refuses the call after the limit, without calling the model", async () => {
    const inner = new MockLanguageModelV4({ doGenerate: async () => ok() });
    const limited = limitModelCalls(inner, 2);
    await generateText({ model: limited.model, prompt: "a" });
    await generateText({ model: limited.model, prompt: "b" });
    await expect(
      generateText({ model: limited.model, prompt: "c", maxRetries: 0 }),
    ).rejects.toThrow("model call limit");
    expect(inner.doGenerateCalls).toHaveLength(2);
    expect(limited.calls()).toBe(2);
  });
});
