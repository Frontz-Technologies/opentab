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
import { PinnedWidgets } from "../components/dashboard/pinned-widgets";
import { useAiChatStore } from "../hooks/use-ai-chat-store";
import type { PinnedWidget } from "../lib/dashboard-widgets";

const revenue: PinnedWidget = {
  id: "revenue",
  state: "ok",
  currency: "EUR",
  total: 1200,
  comparison: {
    start: "2025-01-01",
    end: "2025-07-15",
    total: 800,
    deltaPercent: 50,
  },
  lastSynced: null,
  timeZone: "UTC",
};
const unpaid: PinnedWidget = {
  id: "unpaid",
  state: "ok",
  currency: "EUR",
  outstanding: 744,
  overdue: 620,
  overdueCount: 1,
  lastSynced: "2026-07-15T08:00:00.000Z",
  timeZone: "UTC",
};

function show(widgets: PinnedWidget[], chatEnabled = true) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PinnedWidgets widgets={widgets} chatEnabled={chatEnabled} />
    </NextIntlClientProvider>,
  );
}

describe("PinnedWidgets", () => {
  beforeEach(() => {
    act(() => useAiChatStore.setState({ isOpen: false, draft: null }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("labels the period and says where the numbers come from", () => {
    show([revenue, unpaid]);
    expect(screen.getByText(/Revenue · Year to date/)).toBeTruthy();
    expect(screen.getByText(/Unpaid invoices · Now/)).toBeTruthy();
    expect(screen.getByText("Based on what you entered")).toBeTruthy();
    expect(screen.getByText(/Last synced/)).toBeTruthy();
  });

  it("an error card says so and leaves the other widget", () => {
    show([revenue, { id: "unpaid", state: "error" }]);
    expect(screen.getByText("Could not load this widget")).toBeTruthy();
    expect(screen.getByTestId("widget-revenue")).toBeTruthy();
  });

  it("Ask about this opens the chat with the question and sends nothing", () => {
    show([revenue, unpaid]);
    fireEvent.click(
      screen.getAllByRole("button", { name: /Ask about this/ })[1],
    );
    const s = useAiChatStore.getState();
    expect(s.isOpen).toBe(true);
    expect(s.draft?.text).toBe(en.dashboard.widgets.unpaid.question);
  });

  it("shows no Ask about this button when chat is off", () => {
    show([revenue, unpaid], false);
    expect(screen.queryByRole("button", { name: /Ask about this/ })).toBeNull();
  });
});
