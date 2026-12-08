import { beforeEach, describe, expect, it, vi } from "vitest";
import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { parseUiStreamChunks } from "./helpers/ai-stream";

const getSessionMock = vi.fn();
const getAiSettingsSecretMock = vi.fn();
const isAiChatEnabledMock = vi.fn();
const createChatModelMock = vi.fn();
const getSystemPromptMock = vi.fn();
const aiRateLimiterCheckMock = vi.fn();
const createDraftExpenseMock = vi.fn();
const createDraftInvoiceMock = vi.fn();

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/lib/ai/settings", () => ({
  getAiSettingsSecret: getAiSettingsSecretMock,
  isAiChatEnabled: isAiChatEnabledMock,
}));

vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  createChatModel: createChatModelMock,
}));

vi.mock("@/lib/ai/system-prompt", () => ({
  getSystemPrompt: getSystemPromptMock,
}));

vi.mock("@/lib/ai/rate-limiter", () => ({
  aiRateLimiter: {
    check: aiRateLimiterCheckMock,
  },
}));

vi.mock("@/lib/reports/queries", () => ({}));

vi.mock("@/lib/tool-catalogue", () => ({
  getToolContext: async () => ({
    now: () => new Date("2026-12-10T12:00:00Z"),
    timeZone: "UTC",
  }),
  todayInZone: () => "2026-12-10",
}));

vi.mock("@/lib/expenses/draft-expenses", () => ({
  createDraftExpense: createDraftExpenseMock,
}));

vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: createDraftInvoiceMock,
}));

function makeSession(role: "owner" | "accountant" = "owner") {
  return {
    user: {
      id: "user-1",
      name: "Alex",
      email: "alex@example.com",
      locale: "en",
    },
    org: {
      id: "org-1",
      name: "OpenTab",
      slug: "opentab",
      countryCode: "GR",
      defaultCurrency: "EUR",
      fiscalYearStart: 1,
      taxId: null,
      taxAuthority: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      region: null,
      phone: null,
      setupCompletedSteps: [],
    },
    role,
  };
}

const USAGE = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type StreamChunks = ConstructorParameters<typeof MockLanguageModelV4>[0];

/** A model whose n-th call streams the n-th scripted answer. */
function scriptedModel(
  ...answers: Array<
    | { text: string }
    | { toolCall: { toolName: string; input: unknown; id: string } }
  >
) {
  let call = 0;
  const doStream: NonNullable<StreamChunks>["doStream"] = async () => {
    const answer = answers[Math.min(call++, answers.length - 1)];
    const chunks: Array<Record<string, unknown>> =
      "text" in answer
        ? [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: answer.text },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: USAGE,
            },
          ]
        : [
            {
              type: "tool-call",
              toolCallId: answer.toolCall.id,
              toolName: answer.toolCall.toolName,
              input: JSON.stringify(answer.toolCall.input),
            },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: undefined },
              usage: USAGE,
            },
          ];
    return {
      stream: simulateReadableStream({ chunks }),
    } as never;
  };
  return new MockLanguageModelV4({ doStream });
}

const EXPENSE_INPUT = {
  expenseDate: "2026-04-13",
  items: [{ name: "Office supplies", quantity: 1, unitPrice: 50, taxRate: 24 }],
};
const INVOICE_INPUT = {
  contactId: "11111111-1111-4111-8111-111111111111",
  issueDate: "2026-04-13",
  items: [{ name: "Development", quantity: 1, unitPrice: 100, taxRate: 24 }],
};

function userMessage(text: string): UIMessage {
  return { id: "u1", role: "user", parts: [{ type: "text", text }] };
}

async function post(messages: unknown) {
  const { POST } = await import("@/app/api/ai/chat/route");
  return POST(
    new Request("http://localhost/api/ai/chat", {
      method: "POST",
      body: JSON.stringify({ messages }),
    }),
  );
}

/** Rebuilds the assistant message the browser would hold after a response. */
function assistantFromChunks(
  chunks: Array<{ type: string } & Record<string, unknown>>,
  respond?: { approved: boolean },
  tamper?: (part: Record<string, unknown>) => void,
): UIMessage {
  const call = chunks.find((c) => c.type === "tool-input-available")!;
  const request = chunks.find((c) => c.type === "tool-approval-request")!;
  const part: Record<string, unknown> = {
    type: `tool-${call.toolName as string}`,
    toolCallId: call.toolCallId,
    input: call.input,
    state: respond ? "approval-responded" : "approval-requested",
    approval: {
      id: request.approvalId,
      ...(request.signature ? { signature: request.signature } : {}),
      ...(respond ? { approved: respond.approved } : {}),
    },
  };
  tamper?.(part);
  return {
    id: "a1",
    role: "assistant",
    parts: [{ type: "step-start" }, part as never],
  };
}

describe("POST /api/ai/chat", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_FEATURE_AI_CHAT = "on";
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters!!");
    vi.resetAllMocks();
    aiRateLimiterCheckMock.mockReturnValue({ allowed: true, remaining: 19 });
    getSystemPromptMock.mockResolvedValue("system prompt");
    isAiChatEnabledMock.mockResolvedValue(true);
    getAiSettingsSecretMock.mockResolvedValue({
      enabled: true,
      apiKey: "sk-test",
      model: "openai/gpt-4.1-mini",
    });
    getSessionMock.mockResolvedValue(makeSession());
    createChatModelMock.mockReturnValue(scriptedModel({ text: "Hi" }));
    createDraftExpenseMock.mockResolvedValue({
      expense: { id: "e1", expenseNumber: "EXP-1", total: "62.00" },
    });
    createDraftInvoiceMock.mockResolvedValue({
      invoice: { id: "i1", invoiceNumber: "INV-1", total: "124.00" },
    });
  });

  it("returns 401 when there is no session", async () => {
    getSessionMock.mockResolvedValue(null);
    const response = await post([userMessage("hi")]);
    expect(response.status).toBe(401);
  });

  it("returns 400 when the master AI toggle is off", async () => {
    isAiChatEnabledMock.mockResolvedValue(false);
    const response = await post([userMessage("hi")]);

    expect(response.status).toBe(400);
    expect(getAiSettingsSecretMock).not.toHaveBeenCalled();
  });

  it("returns 400 when AI is not configured", async () => {
    getAiSettingsSecretMock.mockResolvedValue(null);
    const response = await post([userMessage("hi")]);
    expect(response.status).toBe(400);
  });

  it("returns 429 when the org exceeds the AI rate limit", async () => {
    aiRateLimiterCheckMock.mockReturnValue({ allowed: false, remaining: 0 });
    const response = await post([userMessage("hi")]);

    expect(response.status).toBe(429);
    expect(createChatModelMock).not.toHaveBeenCalled();
  });

  it("returns 400 for messages that are not valid UI messages", async () => {
    const response = await post([{ role: "user", content: "hi" }]);

    expect(response.status).toBe(400);
    expect(createChatModelMock).not.toHaveBeenCalled();
  });

  it("streams the model answer as UI message chunks", async () => {
    const response = await post([userMessage("hi")]);
    const chunks = await parseUiStreamChunks(response);

    expect(response.status).toBe(200);
    expect(
      chunks.filter((c) => c.type === "text-delta").map((c) => c.delta),
    ).toEqual(["Hi"]);
  });

  it("sends earlier replies in full: store is off for the default provider only", async () => {
    const model = scriptedModel({ text: "Hi" });
    createChatModelMock.mockReturnValue(model);
    await (await post([userMessage("hi")])).text();
    expect(model.doStreamCalls[0].providerOptions).toEqual({
      openai: { store: false },
    });

    getAiSettingsSecretMock.mockResolvedValue({
      enabled: true,
      apiKey: "sk-test",
      model: "m",
      baseUrl: "https://llm.example.com/v1",
    });
    const custom = scriptedModel({ text: "Hi" });
    createChatModelMock.mockReturnValue(custom);
    await (await post([userMessage("hi")])).text();
    expect(custom.doStreamCalls[0].providerOptions).toBeUndefined();
  });

  it("passes the configured base URL to the chat model", async () => {
    getAiSettingsSecretMock.mockResolvedValue({
      enabled: true,
      apiKey: "sk-test",
      model: "m",
      baseUrl: "https://llm.example.com/v1",
    });
    await post([userMessage("hi")]);

    expect(createChatModelMock).toHaveBeenCalledWith(
      "sk-test",
      "m",
      "https://llm.example.com/v1",
    );
  });

  it("cancels the upstream call when the client disconnects", async () => {
    const model = scriptedModel({ text: "Hi" });
    createChatModelMock.mockReturnValue(model);
    const controller = new AbortController();
    const { POST } = await import("@/app/api/ai/chat/route");
    const response = await POST(
      new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ messages: [userMessage("hi")] }),
        signal: controller.signal,
      }),
    );
    await parseUiStreamChunks(response);

    const upstream = model.doStreamCalls[0].abortSignal;
    expect(upstream?.aborted).toBe(false);
    controller.abort();
    expect(upstream?.aborted).toBe(true);
  });

  it("gives accountants no write tools", async () => {
    getSessionMock.mockResolvedValue(makeSession("accountant"));
    const model = scriptedModel({ text: "Hi" });
    createChatModelMock.mockReturnValue(model);

    const response = await post([userMessage("hi")]);
    const chunks = await parseUiStreamChunks(response);

    // The approval map names write tools this role lacks: no error, no tool run.
    expect(response.status).toBe(200);
    expect(chunks.some((c) => c.type === "error")).toBe(false);
    expect(chunks.some((c) => c.type === "text-delta")).toBe(true);
    expect(chunks.some((c) => c.type === "tool-approval-request")).toBe(false);
    expect(createDraftExpenseMock).not.toHaveBeenCalled();
    expect(createDraftInvoiceMock).not.toHaveBeenCalled();
    const toolNames = (model.doStreamCalls[0].tools ?? []).map((t) => t.name);
    expect(toolNames).toContain("getRevenueSummary");
    expect(toolNames).not.toContain("createDraftExpense");
    expect(toolNames).not.toContain("createDraftInvoice");
  });

  it("returns a generic error text when the model stream fails", async () => {
    createChatModelMock.mockReturnValue(
      new MockLanguageModelV4({
        doStream: async () => {
          throw new Error("provider key sk-secret rejected");
        },
      }),
    );

    const response = await post([userMessage("hi")]);
    const chunks = await parseUiStreamChunks(response);
    const error = chunks.find((c) => c.type === "error");

    expect(error).toBeDefined();
    expect(JSON.stringify(error)).not.toContain("sk-secret");
  });

  describe("tool approval", () => {
    async function firstTurn(
      toolName: string,
      input: unknown,
      thenText = "Created.",
    ) {
      const model = scriptedModel(
        { toolCall: { toolName, input, id: "call-1" } },
        { text: thenText },
      );
      createChatModelMock.mockReturnValue(model);
      const chunks = await parseUiStreamChunks(await post([userMessage("go")]));
      return { model, chunks };
    }

    it("pauses createDraftExpense for approval and creates nothing", async () => {
      const { chunks } = await firstTurn("createDraftExpense", EXPENSE_INPUT);

      expect(chunks.some((c) => c.type === "tool-approval-request")).toBe(true);
      expect(createDraftExpenseMock).not.toHaveBeenCalled();
    });

    it("creates nothing and tells the model when the user rejects", async () => {
      const { model, chunks } = await firstTurn(
        "createDraftExpense",
        EXPENSE_INPUT,
      );

      const response = await post([
        userMessage("go"),
        assistantFromChunks(chunks, { approved: false }),
      ]);
      await response.text();

      expect(createDraftExpenseMock).not.toHaveBeenCalled();
      const prompt = JSON.stringify(model.doStreamCalls[1].prompt);
      expect(prompt).toContain("tool-result");
      expect(prompt).toMatch(/denied/i);
    });

    it("creates exactly one expense when the user approves", async () => {
      const { chunks } = await firstTurn("createDraftExpense", EXPENSE_INPUT);

      const response = await post([
        userMessage("go"),
        assistantFromChunks(chunks, { approved: true }),
      ]);
      await response.text();

      expect(createDraftExpenseMock).toHaveBeenCalledTimes(1);
      expect(createDraftExpenseMock.mock.calls[0][0]).toBe("org-1");
    });

    it("pauses, then creates exactly one invoice on approval", async () => {
      const { chunks } = await firstTurn("createDraftInvoice", INVOICE_INPUT);
      expect(createDraftInvoiceMock).not.toHaveBeenCalled();

      await (
        await post([
          userMessage("go"),
          assistantFromChunks(chunks, { approved: true }),
        ])
      ).text();

      expect(createDraftInvoiceMock).toHaveBeenCalledTimes(1);
    });

    it("works end to end with the e2e mock model script", async () => {
      const { createMockChatModel } = await import("@/lib/ai/mock-model");
      createChatModelMock.mockImplementation(() => createMockChatModel());

      const chunks = await parseUiStreamChunks(
        await post([userMessage("[e2e:expense] add one")]),
      );
      expect(chunks.some((c) => c.type === "tool-approval-request")).toBe(true);

      const resumed = await parseUiStreamChunks(
        await post([
          userMessage("[e2e:expense] add one"),
          assistantFromChunks(chunks, { approved: true }),
        ]),
      );
      expect(createDraftExpenseMock).toHaveBeenCalledTimes(1);
      expect(
        resumed.filter((c) => c.type === "text-delta").map((c) => c.delta),
      ).toEqual(["Done."]);
    });

    it("rejects an approval that carries no signature", async () => {
      const { chunks } = await firstTurn("createDraftExpense", EXPENSE_INPUT);

      const response = await post([
        userMessage("go"),
        assistantFromChunks(chunks, { approved: true }, (part) => {
          delete (part.approval as Record<string, unknown>).signature;
        }),
      ]);
      await response.text();

      expect(createDraftExpenseMock).not.toHaveBeenCalled();
    });

    it("rejects an approval whose input was changed after signing", async () => {
      const { chunks } = await firstTurn("createDraftExpense", EXPENSE_INPUT);

      const response = await post([
        userMessage("go"),
        assistantFromChunks(chunks, { approved: true }, (part) => {
          part.input = {
            ...EXPENSE_INPUT,
            items: [
              { name: "Forged", quantity: 1, unitPrice: 9999, taxRate: 0 },
            ],
          };
        }),
      ]);
      await response.text();

      expect(createDraftExpenseMock).not.toHaveBeenCalled();
    });
  });
});
