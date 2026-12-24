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
import { AiChatMessages } from "../components/ai/ai-chat-messages";
import { AiChatFooter } from "../components/ai/ai-chat-panel";
import { AiSetupCard } from "../components/ai/ai-setup-card";
import { useAiChatStore } from "../hooks/use-ai-chat-store";

vi.mock("@/lib/actions/ai-threads", () => ({
  listAiThreads: async () => ({ ok: true, data: { threads: [] } }),
  loadAiThread: async () => ({
    ok: false,
    error: { code: "not_found", message: "" },
  }),
  deleteAiThread: vi.fn(),
}));

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

Element.prototype.scrollIntoView = vi.fn();

function intl(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>
  );
}

describe("AiSetupCard", () => {
  afterEach(cleanup);

  it.each([
    ["no_key", /Add an API key/],
    ["no_model", /Choose a chat model/],
    ["off", /switched off/],
  ] as const)(
    "tells an owner what %s needs and links the settings",
    (state, text) => {
      render(intl(<AiSetupCard state={state} canManage />));

      expect(screen.getByText(text)).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: "Open AI settings" })
          .getAttribute("href"),
      ).toBe("/settings/integrations/ai");
      expect(screen.queryByText(/Ask an owner or admin/)).toBeNull();
    },
  );

  it.each(["no_key", "no_model", "off"] as const)(
    "offers no way to the settings in the demo account, even to an owner, in %s",
    (state) => {
      render(intl(<AiSetupCard state={state} canManage demo />));

      expect(screen.getByText(/AI is not available in the demo/)).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByText(/Open AI settings/)).toBeNull();
    },
  );

  it.each(["no_key", "no_model", "off"] as const)(
    "tells someone who cannot manage settings, in %s, one sentence on who can set it up, with no link",
    (state) => {
      render(intl(<AiSetupCard state={state} canManage={false} />));

      expect(
        screen.getByText(/Ask an owner or admin of your organisation/),
      ).toBeTruthy();
      expect(
        screen.queryByText(/Add an API key|Choose a chat model|switched off/),
      ).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
    },
  );
});

describe("the chat footer", () => {
  beforeEach(() => {
    refreshMock.mockReset();
    window.sessionStorage.clear();
    act(() => useAiChatStore.setState({ isOpen: true }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    act(() => useAiChatStore.setState({ isOpen: false }));
  });

  const view = (setup: "ready" | "no_key") =>
    intl(
      <AiChatProvider>
        <AiChatMessages />
        <AiChatFooter setup={setup} canManage />
      </AiChatProvider>,
    );

  it("shows the card and no question box when the assistant is not set up", () => {
    render(view("no_key"));

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Ask about revenue/)).toBeNull();
  });

  it("swaps the question box for the card when the route answers that the key is gone, without a red error", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { code: "ai_not_set_up", state: "no_key" },
            { status: 400 },
          ),
        ),
    );
    render(view("ready"));
    const input = await screen.findByPlaceholderText(/Ask about revenue/);
    await vi.waitFor(() =>
      expect((input as HTMLTextAreaElement).disabled).toBe(false),
    );

    fireEvent.change(input, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    });

    expect(await screen.findByText(/Add an API key/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Ask about revenue/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("brings the question box back once the layout reports ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { code: "ai_not_set_up", state: "no_key" },
            { status: 400 },
          ),
        ),
    );
    const { rerender } = render(view("ready"));
    const input = await screen.findByPlaceholderText(/Ask about revenue/);
    await vi.waitFor(() =>
      expect((input as HTMLTextAreaElement).disabled).toBe(false),
    );
    fireEvent.change(input, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    });
    await screen.findByText(/Add an API key/);

    rerender(view("no_key"));
    rerender(view("ready"));

    expect(
      await screen.findByPlaceholderText(/Ask about revenue/),
    ).toBeTruthy();
  });

  it("refreshes the layout on the refusal, so a key saved afterwards brings the question box back", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { code: "ai_not_set_up", state: "no_key" },
            { status: 400 },
          ),
        ),
    );
    const { rerender } = render(view("ready"));
    // The refresh is what makes the layout report the real state.
    refreshMock.mockImplementation(() => rerender(view("no_key")));
    const input = await screen.findByPlaceholderText(/Ask about revenue/);
    await vi.waitFor(() =>
      expect((input as HTMLTextAreaElement).disabled).toBe(false),
    );
    fireEvent.change(input, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    });
    await screen.findByText(/Add an API key/);

    expect(refreshMock).toHaveBeenCalled();

    // The key is saved in this tab: the layout now says ready.
    rerender(view("ready"));

    expect(
      await screen.findByPlaceholderText(/Ask about revenue/),
    ).toBeTruthy();
  });
});
