// @vitest-environment jsdom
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
import { AiChatProvider } from "../components/ai/ai-chat-provider";
import { AiChatInput } from "../components/ai/ai-chat-input";
import { useAiChatStore } from "../hooks/use-ai-chat-store";

const { listMock, loadMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  loadMock: vi.fn(),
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
  deleteAiThread: vi.fn(),
}));

const fetchMock = vi.fn();

function input() {
  return screen.getByPlaceholderText(
    /Ask about revenue/,
  ) as HTMLTextAreaElement;
}

async function renderInput() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiChatProvider>
        <AiChatInput />
      </AiChatProvider>
    </NextIntlClientProvider>,
  );
  await vi.waitFor(() => expect(input().disabled).toBe(false));
}

describe("chat draft from a dashboard widget", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    listMock.mockResolvedValue([]);
    loadMock.mockResolvedValue(null);
    vi.stubGlobal("fetch", fetchMock);
    act(() => useAiChatStore.setState({ isOpen: true, draft: null }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("openWith opens the chat and sets the draft", () => {
    act(() => useAiChatStore.setState({ isOpen: false }));
    act(() => useAiChatStore.getState().openWith("How much is unpaid?"));
    const s = useAiChatStore.getState();
    expect(s.isOpen).toBe(true);
    expect(s.draft?.text).toBe("How much is unpaid?");
  });

  it("puts the question in the input and sends nothing", async () => {
    act(() => useAiChatStore.setState({ isOpen: true }));
    await renderInput();
    act(() => useAiChatStore.getState().openWith("How much is unpaid?"));
    await vi.waitFor(() => expect(input().value).toBe("How much is unpaid?"));
    expect(useAiChatStore.getState().draft).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a draft set before the input exists lands when it mounts", async () => {
    act(() => useAiChatStore.getState().openWith("Early question"));
    await renderInput();
    await vi.waitFor(() => expect(input().value).toBe("Early question"));
  });

  it("replaces typed text, and asking the same question twice works again", async () => {
    await renderInput();
    fireEvent.change(input(), { target: { value: "half typed" } });
    act(() => useAiChatStore.getState().openWith("Question A"));
    await vi.waitFor(() => expect(input().value).toBe("Question A"));

    fireEvent.change(input(), { target: { value: "edited" } });
    act(() => useAiChatStore.getState().openWith("Question A"));
    await vi.waitFor(() => expect(input().value).toBe("Question A"));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
