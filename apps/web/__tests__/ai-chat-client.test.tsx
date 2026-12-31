// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AiChatProvider, useAiChat } from "../components/ai/ai-chat-provider";
import { AiChatMessages } from "../components/ai/ai-chat-messages";
import { AiChatInput } from "../components/ai/ai-chat-input";
import { AiChatHeader } from "../components/ai/ai-chat-header";
import { useAiChatStore } from "../hooks/use-ai-chat-store";

const { listMock, loadMock, deleteMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  loadMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock("@/app/(app)/contacts/actions", () => ({
  getContactForCard: async () => ({
    ok: true,
    data: { name: "Stored Ltd", city: null, taxIdEnd: null },
  }),
}));

vi.mock("@/app/(app)/invoices/draft-card-actions", () => ({
  previewDraftForCard: async () => ({
    ok: true,
    data: {
      dueDate: null,
      currency: "EUR",
      baseCurrency: "EUR",
      exchangeRate: "1.000000",
      netTotal: "100.00",
      vatTotal: "24.00",
      total: "124.00",
    },
  }),
}));

vi.mock("@/lib/actions/ai-threads", () => ({
  // The mocks below answer in the thread's own shape; wrap it as a result.
  listAiThreads: async () => ({
    ok: true,
    data: { threads: await listMock() },
  }),
  loadAiThread: async (input: unknown) => {
    const thread = await loadMock(input);
    return thread
      ? { ok: true, data: thread }
      : { ok: false, error: { code: "not_found", message: "" } };
  },
  deleteAiThread: deleteMock,
}));

// jsdom has no layout, so it has no scrollIntoView either.
const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;

const encoder = new TextEncoder();

/** A streaming response the test feeds chunk by chunk. */
function controlledResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const push = (chunk: unknown) =>
    controller.enqueue(
      encoder.encode(
        `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`,
      ),
    );
  const response = new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
  return { response, push, close: () => controller.close() };
}

/** Calls the thread controls directly, as a fast user or a script could. */
function PickButtons() {
  const { selectThread, startNewChat } = useAiChat();
  return (
    <>
      <button onClick={() => void selectThread("t-1")}>pick t-1</button>
      <button onClick={() => void selectThread("t-2")}>pick t-2</button>
      <button onClick={startNewChat}>start new</button>
    </>
  );
}

function savedThread(id: string, text: string) {
  return {
    id,
    title: id,
    messages: [
      { id: `u-${id}`, role: "user", parts: [{ type: "text", text }] },
    ],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

// The panel is open, as it is when the user can type. Threads load on open.
const buttonReady = (name: string) =>
  vi.waitFor(() =>
    expect(
      (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );

async function renderChat() {
  act(() => useAiChatStore.setState({ isOpen: true }));
  const view = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiChatProvider>
        <AiChatHeader />
        <AiChatMessages />
        <AiChatInput />
        <PickButtons />
      </AiChatProvider>
    </NextIntlClientProvider>,
  );
  await vi.waitFor(() =>
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(false),
  );
  return view;
}

async function sendQuestion(text: string) {
  fireEvent.change(screen.getByPlaceholderText(/Ask about revenue/), {
    target: { value: text },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  });
}

describe("AI chat client", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    listMock.mockResolvedValue([]);
    loadMock.mockResolvedValue(null);
    deleteMock.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    act(() => useAiChatStore.setState({ isOpen: false }));
  });

  it("renders assistant text while the response is still streaming", async () => {
    const stream = controlledResponse();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
    await renderChat();

    await sendQuestion("hello");
    await act(async () => {
      stream.push({ type: "start" });
      stream.push({ type: "text-start", id: "t1" });
      stream.push({ type: "text-delta", id: "t1", delta: "Partial" });
    });

    // The stream is still open: text is on screen and the input is locked.
    expect(await screen.findByText("Partial")).toBeTruthy();
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(true);

    await act(async () => {
      stream.push({ type: "text-delta", id: "t1", delta: " answer" });
    });
    expect(await screen.findByText("Partial answer")).toBeTruthy();

    await act(async () => {
      stream.push({ type: "text-end", id: "t1" });
      stream.push({ type: "finish" });
      stream.push("[DONE]");
      stream.close();
    });
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(false);
  });

  it("on a conflict reloads the thread, restores the text and sends nothing again", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("Conflict", { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();
    loadMock.mockResolvedValue(savedThread("other-tab", "from the other tab"));

    await sendQuestion("my typed question");

    expect(await screen.findByText("from the other tab")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/another tab/);
    const input = screen.getByPlaceholderText(
      /Ask about revenue/,
    ) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(input.value).toBe("my typed question"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Approve", true],
    ["Reject", false],
  ])("sends the %s answer back to the server", async (label, approved) => {
    const first = controlledResponse();
    const second = controlledResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response);
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();

    await sendQuestion("add an expense");
    await act(async () => {
      first.push({ type: "start" });
      first.push({ type: "start-step" });
      first.push({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "createDraftInvoice",
        input: {
          contactId: "11111111-1111-4111-8111-111111111111",
          issueDate: "2026-04-13",
          items: [{ name: "Pens" }],
        },
      });
      first.push({
        type: "tool-approval-request",
        approvalId: "approval-1",
        toolCallId: "call-1",
      });
      first.push({ type: "finish-step" });
      first.push({ type: "finish" });
      first.push("[DONE]");
      first.close();
    });

    expect(await screen.findByText("Create draft invoice")).toBeTruthy();
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(true);
    await buttonReady(label);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(Object.keys(body).sort()).toEqual(["id", "message"]);
    const part = body.message.parts.find(
      (p: { type: string }) => p.type === "tool-createDraftInvoice",
    );
    expect(part.state).toBe("approval-responded");
    expect(part.approval).toMatchObject({ id: "approval-1", approved });
    second.close();
  });

  it("after a failed approval reloads the thread, so the card can be answered again", async () => {
    const first = controlledResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(new Response("limit", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();

    await sendQuestion("add an expense");
    await act(async () => {
      first.push({ type: "start" });
      first.push({ type: "start-step" });
      first.push({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "createDraftInvoice",
        input: {
          contactId: "11111111-1111-4111-8111-111111111111",
          issueDate: "2026-04-13",
          items: [{ name: "Pens" }],
        },
      });
      first.push({
        type: "tool-approval-request",
        approvalId: "approval-1",
        toolCallId: "call-1",
      });
      first.push({ type: "finish-step" });
      first.push({ type: "finish" });
      first.push("[DONE]");
      first.close();
    });
    expect(await screen.findByText("Create draft invoice")).toBeTruthy();

    // The server still waits for the answer: its copy has the card pending.
    loadMock.mockResolvedValue({
      id: "any",
      title: "t",
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", text: "Server copy" },
            {
              type: "tool-createDraftInvoice",
              toolCallId: "call-1",
              state: "approval-requested",
              input: {
                contactId: "11111111-1111-4111-8111-111111111111",
                issueDate: "2026-04-13",
                items: [{ name: "Pens" }],
              },
              approval: { id: "approval-1" },
            },
          ],
        },
      ],
    });
    await buttonReady("Approve");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    await vi.waitFor(() => expect(loadMock).toHaveBeenCalled());
    expect(await screen.findByText("Server copy")).toBeTruthy();
    await vi.waitFor(() =>
      expect(screen.queryByText("Answer sent")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives the text back after a message that is too long", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("message_too_long", { status: 413 }));
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();

    await sendQuestion("a very long question");

    const input = screen.getByPlaceholderText(
      /Ask about revenue/,
    ) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(input.value).toBe("a very long question"));
    expect(screen.getByRole("alert").textContent).toMatch(/too long/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not bring a refused text back when the panel is opened again", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("message_too_long", { status: 413 })),
    );
    function Toggle() {
      const [shown, setShown] = useState(true);
      return (
        <>
          <button onClick={() => setShown((v) => !v)}>toggle input</button>
          {shown ? <AiChatInput /> : null}
        </>
      );
    }
    act(() => useAiChatStore.setState({ isOpen: true }));
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <AiChatProvider>
          <Toggle />
        </AiChatProvider>
      </NextIntlClientProvider>,
    );
    const field = () =>
      screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(field().disabled).toBe(false));
    await sendQuestion("a very long question");
    await vi.waitFor(() => expect(field().value).toBe("a very long question"));

    fireEvent.click(screen.getByText("toggle input"));
    fireEvent.click(screen.getByText("toggle input"));

    expect(field().value).toBe("");
  });

  it("shows the card as unanswered again when the approval cannot be sent and the thread cannot be read", async () => {
    const first = controlledResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(controlledResponse().response);
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();
    await sendQuestion("add an expense");
    await act(async () => {
      first.push({ type: "start" });
      first.push({ type: "start-step" });
      first.push({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "createDraftInvoice",
        input: {
          contactId: "11111111-1111-4111-8111-111111111111",
          issueDate: "2026-04-13",
          items: [{ name: "Pens" }],
        },
      });
      first.push({
        type: "tool-approval-request",
        approvalId: "approval-1",
        toolCallId: "call-1",
      });
      first.push({ type: "finish-step" });
      first.push({ type: "finish" });
      first.push("[DONE]");
      first.close();
    });
    await screen.findByText("Create draft invoice");
    loadMock.mockRejectedValue(new Error("offline"));

    await buttonReady("Approve");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    await vi.waitFor(() =>
      expect(screen.queryByText("Answer sent")).toBeNull(),
    );
    await buttonReady("Approve");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  /** Shows a pending approval card, then answers the next request with `next`. */
  async function approvalCardThenFail(next: Response) {
    const first = controlledResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(next);
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();
    await sendQuestion("add an expense");
    await act(async () => {
      first.push({ type: "start" });
      first.push({ type: "start-step" });
      first.push({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "createDraftInvoice",
        input: {
          contactId: "11111111-1111-4111-8111-111111111111",
          issueDate: "2026-04-13",
          items: [{ name: "Pens" }],
        },
      });
      first.push({
        type: "tool-approval-request",
        approvalId: "approval-1",
        toolCallId: "call-1",
      });
      first.push({ type: "finish-step" });
      first.push({ type: "finish" });
      first.push("[DONE]");
      first.close();
    });
    await screen.findByText("Create draft invoice");
    return fetchMock;
  }

  it("shows the result when another tab already answered the approval", async () => {
    const fetchMock = await approvalCardThenFail(
      new Response("No matching approval", { status: 400 }),
    );
    loadMock.mockResolvedValue({
      id: "any",
      title: "t",
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-createDraftInvoice",
              toolCallId: "call-1",
              state: "output-available",
              input: {
                contactId: "11111111-1111-4111-8111-111111111111",
                issueDate: "2026-04-13",
                items: [{ name: "Pens" }],
              },
              output: { created: true },
              approval: { id: "approval-1", approved: true },
            },
            { type: "text", text: "Done in the other tab." },
          ],
        },
      ],
    });

    await buttonReady("Approve");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(await screen.findByText("Done in the other tab.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not open the card again when the thread was deleted", async () => {
    const fetchMock = await approvalCardThenFail(
      new Response("Not Found", { status: 404 }),
    );

    await buttonReady("Approve");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(loadMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives the text back each time a message is refused", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        async () => new Response("message_too_long", { status: 413 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();
    const input = () =>
      screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement;

    await sendQuestion("first long text");
    await vi.waitFor(() => expect(input().value).toBe("first long text"));
    await sendQuestion("second long text");

    await vi.waitFor(() => expect(input().value).toBe("second long text"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("opens the picked thread at its newest message", async () => {
    loadMock.mockImplementation(async ({ id }: { id: string }) =>
      savedThread(id, `text of ${id}`),
    );
    await renderChat();

    await act(async () => {
      fireEvent.click(screen.getByText("pick t-1"));
    });
    await screen.findByText("text of t-1");
    scrollIntoView.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByText("pick t-2"));
    });
    await screen.findByText("text of t-2");

    expect(scrollIntoView).toHaveBeenCalled();
    const end = scrollIntoView.mock.contexts.at(-1) as HTMLElement;
    expect(end.parentElement?.lastElementChild).toBe(end);
  });

  it("opens a restored chat at its newest message", async () => {
    window.sessionStorage.setItem("opentab.ai.thread", "thread-7");
    loadMock.mockResolvedValue(savedThread("thread-7", "old question"));
    await renderChat();
    await screen.findByText("old question");

    expect(scrollIntoView).toHaveBeenCalledWith({ block: "end" });
  });

  it("shows the request-failed text for an HTTP error, not the server text", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("AI not configured", { status: 400 })),
    );
    await renderChat();

    await sendQuestion("hello");

    expect(
      await screen.findByText(
        "The assistant is not available right now. Try again later.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("AI not configured")).toBeNull();
  });

  it("shows the rate-limit text for a 429", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("AI rate limit exceeded", { status: 429 }),
        ),
    );
    await renderChat();

    await sendQuestion("hello");

    expect(
      await screen.findByText(
        "Too many requests. Wait a moment and try again.",
      ),
    ).toBeTruthy();
  });

  it("sends only the newest message with the thread id", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => controlledResponse().response);
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();

    await sendQuestion("first question");

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.messages).toBeUndefined();
    expect(JSON.stringify(body.message)).toContain("first question");
  });

  it("restores the thread this tab had open", async () => {
    window.sessionStorage.setItem("opentab.ai.thread", "thread-7");
    listMock.mockResolvedValue([
      { id: "thread-7", title: "Saved", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    loadMock.mockResolvedValue({
      id: "thread-7",
      title: "Saved",
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "old question" }],
        },
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", text: "old answer" }],
        },
      ],
    });
    await renderChat();

    expect(await screen.findByText("old question")).toBeTruthy();
    expect(screen.getByText("old answer")).toBeTruthy();
    expect(loadMock).toHaveBeenCalledWith({ id: "thread-7" });
  });

  it("starts a new chat when the remembered thread is gone", async () => {
    window.sessionStorage.setItem("opentab.ai.thread", "someone-elses");
    await renderChat();

    expect(screen.getByText("Ask a financial question")).toBeTruthy();
  });

  it("switches to a saved thread from the history menu", async () => {
    listMock.mockResolvedValue([
      { id: "t-1", title: "Old chat", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    loadMock.mockImplementation(async ({ id }: { id: string }) => ({
      id,
      title: "Old chat",
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "from t-1" }] },
      ],
    }));
    await renderChat();

    fireEvent.click(screen.getByRole("button", { name: "Chat history" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Old chat" }));

    expect(await screen.findByText("from t-1")).toBeTruthy();
  });

  it("shows the last thread picked when two loads finish out of order", async () => {
    const first = deferred<ReturnType<typeof savedThread>>();
    const second = deferred<ReturnType<typeof savedThread>>();
    loadMock.mockImplementation(({ id }: { id: string }) =>
      id === "t-1" ? first.promise : second.promise,
    );
    await renderChat();

    fireEvent.click(screen.getByText("pick t-1"));
    fireEvent.click(screen.getByText("pick t-2"));
    await act(async () => second.resolve(savedThread("t-2", "from t-2")));
    await act(async () => first.resolve(savedThread("t-1", "from t-1")));

    expect(await screen.findByText("from t-2")).toBeTruthy();
    expect(screen.queryByText("from t-1")).toBeNull();
  });

  it("keeps a new chat when a thread load finishes after it", async () => {
    const pending = deferred<ReturnType<typeof savedThread>>();
    loadMock.mockReturnValue(pending.promise);
    await renderChat();

    fireEvent.click(screen.getByText("pick t-1"));
    fireEvent.click(screen.getByText("start new"));
    await act(async () => pending.resolve(savedThread("t-1", "from t-1")));

    expect(screen.queryByText("from t-1")).toBeNull();
    expect(screen.getByText("Ask a financial question")).toBeTruthy();
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(false);
  });

  it("does not show a running reply in the thread opened meanwhile", async () => {
    const stream = controlledResponse();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
    loadMock.mockResolvedValue(savedThread("t-2", "from t-2"));
    await renderChat();

    await sendQuestion("question in the first chat");
    await act(async () => {
      stream.push({ type: "start" });
      stream.push({ type: "text-start", id: "t1" });
      stream.push({ type: "text-delta", id: "t1", delta: "early text" });
    });
    expect(await screen.findByText("early text")).toBeTruthy();

    fireEvent.click(screen.getByText("pick t-2"));
    expect(await screen.findByText("from t-2")).toBeTruthy();
    await act(async () => {
      try {
        stream.push({ type: "text-delta", id: "t1", delta: " late text" });
      } catch {
        // Switching cancelled the request, so the stream is already closed.
      }
    });

    expect(screen.queryByText(/early text/)).toBeNull();
    expect(screen.queryByText(/late text/)).toBeNull();
    expect(screen.queryByText("question in the first chat")).toBeNull();
  });

  it("shows a message when the thread is full", async () => {
    let scrolledBefore = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        // The question itself is on screen by now; only the error is left.
        await vi.waitFor(() =>
          expect(screen.getByText("one more")).toBeTruthy(),
        );
        scrolledBefore = scrollIntoView.mock.calls.length;
        return new Response("thread_full", { status: 413 });
      }),
    );
    await renderChat();

    await sendQuestion("one more");

    expect(
      await screen.findByText(
        "This chat is full. Start a new chat to continue.",
      ),
    ).toBeTruthy();
    // The text at the end of a long chat is scrolled into view.
    const end = scrollIntoView.mock.contexts.at(-1) as HTMLElement;
    expect(end.previousElementSibling?.getAttribute("role")).toBe("alert");
    expect(scrollIntoView.mock.calls.length).toBeGreaterThan(scrolledBefore);
  });
});
