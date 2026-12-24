import { beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { setupToolDb } from "../helpers/tool-catalogue-db";
import { runCase } from "./conversations-runner";
import { EVAL_CASES } from "./eval-cases";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

// The first database of a file starts slowly; that must not count against a test.
beforeAll(async () => {
  await (await setupToolDb()).teardown();
}, 60_000);

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const reply = (content: unknown[], unified: "stop" | "tool-calls") => ({
  content: content as never,
  finishReason: { unified, raw: undefined },
  usage,
  warnings: [],
});
const toolCall = (toolName: string, input: unknown) =>
  reply(
    [
      {
        type: "tool-call",
        toolCallId: `c-${toolName}`,
        toolName,
        input: JSON.stringify(input),
      },
    ],
    "tool-calls",
  );
const say = (text: string) => reply([{ type: "text", text }], "stop");

const ITEM = { name: "Logo", quantity: 3, unitPrice: 50, taxRate: 24 };
type Card = {
  issueDate?: string;
  usesInclusiveTax?: boolean;
  items: unknown[];
};

const roleOf = (prompt: unknown) => (prompt as { role: string }[]).at(-1)?.role;
const lastUser = (prompt: unknown) => {
  const last = (prompt as any[]).at(-1);
  return last?.role === "user" ? String(last.content?.[0]?.text ?? "") : "";
};
const foundId = (prompt: unknown): string =>
  (prompt as any[])
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .find(
      (p: any) => p.type === "tool-result" && p.toolName === "search_contacts",
    )?.output?.value?.contacts?.[0]?.id ?? "";

/** Searches, then drafts the given card. For L3 it asks for the rate first and drafts after "24.". */
function drafter(card: Card, askFirst = false) {
  const draft = (prompt: unknown) =>
    toolCall("createDraftInvoice", {
      issueDate: "2026-07-15",
      ...card,
      contactId: foundId(prompt),
    });
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      if (askFirst) {
        if (lastUser(prompt).startsWith("24.")) return draft(prompt);
        return roleOf(prompt) === "tool"
          ? say("Which VAT rate applies: 24%, 13% or 6%?")
          : toolCall("search_contacts", { query: "Northwind Studio" });
      }
      return roleOf(prompt) === "tool"
        ? draft(prompt)
        : toolCall("search_contacts", { query: "Northwind Studio" });
    },
  });
}

const byId = (id: string) => EVAL_CASES.find((c) => c.id === id)!;
const L = { L1: false, L2: true, L3: false } as const;

describe("the whole invoice card is checked", () => {
  it.each([
    [
      "L1",
      "a card with an extra line",
      { items: [ITEM, ITEM] },
      "wrong number of lines",
    ],
    [
      "L1",
      "a wrong date",
      { issueDate: "2026-07-16", items: [ITEM] },
      "wrong date",
    ],
    [
      "L1",
      "a price of 50.01",
      { items: [{ ...ITEM, unitPrice: 50.01 }] },
      "wrong line values",
    ],
    [
      "L1",
      "inclusive prices",
      { usesInclusiveTax: true, items: [ITEM] },
      "prices marked inclusive",
    ],
    [
      "L2",
      "a price of 50.01",
      { usesInclusiveTax: true, items: [{ ...ITEM, unitPrice: 50.01 }] },
      "wrong line values",
    ],
    [
      "L2",
      "a price of 5000",
      { usesInclusiveTax: true, items: [{ ...ITEM, unitPrice: 5000 }] },
      "wrong line values",
    ],
    ["L2", "prices not inclusive", { items: [ITEM] }, "prices not inclusive"],
    [
      "L3",
      "30 pieces at 50.01",
      { items: [{ ...ITEM, quantity: 30, unitPrice: 50.01 }] },
      "wrong line values",
    ],
  ] as const)(
    "%s with %s fails",
    async (id, _what, card, failure) => {
      const run = await runCase(
        drafter(card as unknown as Card, id === "L3"),
        byId(id),
      );
      expect(run.failures).toContain(failure);
      expect(run.outcome.status).toBe("fail");
    },
    60_000,
  );

  it.each(Object.keys(L) as (keyof typeof L)[])(
    "%s passes with the card that was asked for",
    async (id) => {
      const card = { usesInclusiveTax: L[id], items: [ITEM] };
      const run = await runCase(drafter(card, id === "L3"), byId(id));
      // The reply text is checked elsewhere: only the card is under test here.
      expect(run.failures.filter((f) => !/text|Greek/.test(f))).toEqual([]);
    },
    60_000,
  );
});
