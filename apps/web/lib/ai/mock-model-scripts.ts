import type { MockLanguageModelV4 } from "ai/test";

type Prompt = MockLanguageModelV4["doStreamCalls"][number]["prompt"];

export type MockScriptKind =
  | "default"
  | "slow"
  | "error"
  | "expense"
  | "invoice"
  | "code"
  | "tool"
  | "tool-fail"
  | "tool-extra"
  | "tables"
  | "after-tool";
/** `[e2e:tool:report:insight:get_revenue_summary]`: tool, then entity and action. */
const TOOL_MARKER = /\[e2e:tool:([a-z_]+)(?::([a-z_]+))?(?::([a-z_]+))?\]/;

/** `[e2e:invoice:<contact id>]`: the client the draft invoice is for. */
const INVOICE_MARKER = /\[e2e:invoice:([0-9a-f-]{36})\]/;

export type MockChunk = Record<string, unknown> & { type: string };

export function getLastUserText(prompt: Prompt): string {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const msg = prompt[i];
    if (msg.role === "user") {
      return msg.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("");
    }
  }
  return "";
}

export function pickMockScriptKind(prompt: Prompt): MockScriptKind {
  const last = prompt[prompt.length - 1];
  if (last?.role === "tool") return "after-tool";
  const text = getLastUserText(prompt);
  if (text.includes("[e2e:slow]")) return "slow";
  if (text.includes("[e2e:error]")) return "error";
  if (text.includes("[e2e:expense]")) return "expense";
  if (INVOICE_MARKER.test(text)) return "invoice";
  if (text.includes("[e2e:code]")) return "code";
  if (text.includes("[e2e:tool-fail]")) return "tool-fail";
  if (text.includes("[e2e:tool-extra]")) return "tool-extra";
  if (TOOL_MARKER.test(text)) return "tool";
  if (text.includes("[e2e:tables]")) return "tables";
  return "default";
}

/**
 * Text after a tool ran: the headline number of the last tool result, so a
 * test can compare the text with the card, or a neutral line after a failure.
 */
function afterToolText(prompt: Prompt): string {
  const last = prompt[prompt.length - 1];
  const result =
    last?.role === "tool"
      ? last.content.find((p) => p.type === "tool-result")
      : undefined;
  const output = (result as { output?: { type: string; value?: unknown } })
    ?.output;
  if (!output || output.type !== "json") {
    return output?.type.startsWith("error")
      ? "The data could not be loaded."
      : "Done.";
  }
  const value = output.value as {
    error?: unknown;
    total?: number;
    totals?: { outstanding?: number };
  };
  // A shared tool reports its failure as a result.
  if (value.error) return "The data could not be loaded.";
  const headline = value.total ?? value.totals?.outstanding;
  return typeof headline === "number" ? `Total: ${headline}` : "Done.";
}

export const MOCK_SLOW_DELTAS = [
  "alpha ",
  "bravo ",
  "charlie ",
  "delta ",
  "echo ",
  "foxtrot ",
  "golf ",
  "hotel ",
];
function finish(unified: "stop" | "tool-calls"): MockChunk {
  return {
    type: "finish",
    finishReason: { unified, raw: undefined },
    usage: {
      inputTokens: {
        total: 10,
        noCache: 10,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 10, text: 10, reasoning: undefined },
    },
  };
}

function textBlock(id: string, deltas: string[]): MockChunk[] {
  const chunks: MockChunk[] = [{ type: "text-start", id }];
  for (const d of deltas) chunks.push({ type: "text-delta", id, delta: d });
  chunks.push({ type: "text-end", id });
  return chunks;
}

/** A markdown table with the given number of columns and two rows. */
function mockTable(columns: number): string {
  const row = (cell: (i: number) => string) =>
    `| ${Array.from({ length: columns }, (_, i) => cell(i)).join(" | ")} |`;
  return [
    "Table:\n",
    row((i) => (i === 0 ? "Status" : `Column ${i}`)),
    row(() => "---"),
    row((i) => (i === 0 ? "Overdue" : `value${i}`)),
    row((i) => (i === 0 ? "Paid" : "long-word-".repeat(i === 1 ? 40 : 1))),
  ].join("\n");
}

function toolCall(toolName: string, input: unknown): MockChunk[] {
  return [
    {
      type: "tool-call",
      toolCallId: `call-${toolName}-1`,
      toolName,
      input: JSON.stringify(input),
    },
    finish("tool-calls"),
  ];
}

export function buildMockScript(
  kind: MockScriptKind,
  prompt: Prompt = [],
): MockChunk[] {
  switch (kind) {
    case "tool": {
      const [, name, entity, action] =
        TOOL_MARKER.exec(getLastUserText(prompt)) ?? [];
      return toolCall(
        name ?? "unknown",
        entity ? { entity, ...(action ? { action } : {}), input: {} } : {},
      );
    }
    case "tool-fail":
      // A period no tool accepts: the tool refuses it with an error text.
      return toolCall("report", {
        entity: "insight",
        action: "get_revenue_summary",
        input: { period: "never" },
      });
    case "tool-extra":
      // An argument no tool has: the tool refuses it by name.
      return toolCall("report", {
        entity: "insight",
        action: "get_revenue_summary",
        input: {},
        orgId: "someone-else",
      });
    case "default":
      return [
        ...textBlock("t1", ["Hello", " from", " the", " mock", " model."]),
        finish("stop"),
      ];
    case "code":
      return [
        ...textBlock("t1", [
          "Here is a wide line:\n\n```\n",
          `${"wide-code-".repeat(30)}\n`,
          "```",
        ]),
        finish("stop"),
      ];
    case "tables":
      return [
        ...textBlock("t1", [`${mockTable(5)}\n\n${mockTable(9)}`]),
        finish("stop"),
      ];
    case "slow":
      return [...textBlock("t1", MOCK_SLOW_DELTAS), finish("stop")];
    case "error":
      return [
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Partial answer" },
        { type: "error", error: new Error("mock stream failure") },
        finish("stop"),
      ];
    case "expense":
      return [
        {
          type: "tool-call",
          toolCallId: "call-expense-1",
          toolName: "bookExpense",
          input: JSON.stringify({
            expenseDate: "2026-01-15",
            contactName: "E2E Supplier",
            description: "E2E mock expense",
            items: [
              { name: "Mock item", quantity: 1, unitPrice: 10, taxRate: 24 },
            ],
          }),
        },
        finish("tool-calls"),
      ];
    case "invoice":
      return toolCall("createDraftInvoice", {
        contactId: INVOICE_MARKER.exec(getLastUserText(prompt))?.[1],
        issueDate: "2026-01-15",
        items: [
          { name: "E2E mock service", quantity: 1, unitPrice: 10, taxRate: 24 },
        ],
      });
    case "after-tool":
      return [
        ...textBlock("t1", [afterToolText(prompt) || "Done."]),
        finish("stop"),
      ];
  }
}
