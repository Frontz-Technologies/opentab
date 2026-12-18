// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { ExpenseMatchPanel } from "@/app/(app)/expenses/new/expense-match-panel";
import type { MatchView } from "@/app/(app)/expenses/match-view";

afterEach(cleanup);

const match: MatchView = {
  kind: "same",
  intro: "You already have this document.",
  items: [
    {
      id: "e1",
      type: "expense",
      title: "TPY12 · Mar 10, 2026 · €124.00",
      lines: [],
    },
    {
      id: "r1",
      type: "source",
      title: "TPY12 · Mar 10, 2026 · €130.00",
      lines: ["Amount: you typed €124.00, on record €130.00"],
    },
  ],
  more: 2,
};

function renderPanel(
  over: Partial<Parameters<typeof ExpenseMatchPanel>[0]> = {},
) {
  const props = {
    match,
    busy: false,
    onOpen: vi.fn(),
    onSeparate: vi.fn(),
    ...over,
  };
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ExpenseMatchPanel {...props} />
    </NextIntlClientProvider>,
  );
  return props;
}

describe("ExpenseMatchPanel", () => {
  it("shows the intro, each match with its differences and the count of the rest", () => {
    renderPanel();
    expect(screen.getByText("You already have this document.")).toBeTruthy();
    expect(screen.getByText(/TPY12 · Mar 10, 2026 · €124.00/)).toBeTruthy();
    expect(screen.getByText(/you typed €124.00/)).toBeTruthy();
    expect(screen.getByText("and 2 more")).toBeTruthy();
  });

  it("opens the match the user chose and offers no button to add a file", () => {
    const props = renderPanel();
    const open = screen.getAllByRole("button", { name: "Open it" });
    expect(open).toHaveLength(2);
    fireEvent.click(open[1]);
    expect(props.onOpen).toHaveBeenCalledWith(match.items[1]);
    expect(screen.queryByText(/Add my file/)).toBeNull();
  });

  it("saves it apart", () => {
    const props = renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Save as separate expense" }),
    );
    expect(props.onSeparate).toHaveBeenCalledTimes(1);
  });

  it("disables the buttons while busy", () => {
    renderPanel({ busy: true });
    for (const b of screen.getAllByRole("button")) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
