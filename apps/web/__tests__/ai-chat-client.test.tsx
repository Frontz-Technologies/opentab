// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AiChatProvider } from "../components/ai/ai-chat-provider";
import { AiChatMessages } from "../components/ai/ai-chat-messages";
import { AiChatInput } from "../components/ai/ai-chat-input";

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

function renderChat() {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiChatProvider>
        <AiChatMessages />
        <AiChatInput />
      </AiChatProvider>
    </NextIntlClientProvider>,
  );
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
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders assistant text while the response is still streaming", async () => {
    const stream = controlledResponse();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
    renderChat();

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
    renderChat();

    await sendQuestion("add an expense");
    await act(async () => {
      first.push({ type: "start" });
      first.push({ type: "start-step" });
      first.push({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "createDraftExpense",
        input: { expenseDate: "2026-04-13", items: [{ name: "Pens" }] },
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

    expect(await screen.findByText("Create draft expense")).toBeTruthy();
    expect(
      (screen.getByPlaceholderText(/Ask about revenue/) as HTMLTextAreaElement)
        .disabled,
    ).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    const part = body.messages
      .at(-1)
      .parts.find(
        (p: { type: string }) => p.type === "tool-createDraftExpense",
      );
    expect(part.state).toBe("approval-responded");
    expect(part.approval).toMatchObject({ id: "approval-1", approved });
    second.close();
  });

  it("shows the request-failed text for an HTTP error, not the server text", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("AI not configured", { status: 400 })),
    );
    renderChat();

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
    renderChat();

    await sendQuestion("hello");

    expect(
      await screen.findByText(
        "Too many requests. Wait a moment and try again.",
      ),
    ).toBeTruthy();
  });
});
