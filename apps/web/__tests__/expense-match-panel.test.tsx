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
      lines: ["Amount: you typed €150,00, on record €124,00"],
    },
    {
      id: "r1",
      type: "source",
      title: "TPY12 · Mar 10, 2026 · €130.00",
      lines: [],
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
    hasFile: false,
    onOpen: vi.fn(),
    onAddFile: vi.fn(),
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
  it("shows the intro, each match and the count of the rest", () => {
    renderPanel();
    expect(screen.getByText("You already have this document.")).toBeTruthy();
    expect(screen.getByText(/TPY12 · Mar 10, 2026 · €124.00/)).toBeTruthy();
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

  it("shows what differs under each match", () => {
    renderPanel();
    expect(
      screen.getByText("Amount: you typed €150,00, on record €124,00"),
    ).toBeTruthy();
  });

  const one: MatchView = { ...match, items: [match.items[0]], more: 0 };

  it("adds the file to the one expense it is the same as, when a file is attached", () => {
    const props = renderPanel({ match: one, hasFile: true });
    fireEvent.click(screen.getByRole("button", { name: "Add my file to it" }));
    expect(props.onAddFile).toHaveBeenCalledWith("e1");
  });

  it.each([
    ["no file is attached", { match: one, hasFile: false }],
    ["the matches are several", { match, hasFile: true }],
    [
      "the match is a similar one",
      { match: { ...one, kind: "similar" as const }, hasFile: true },
    ],
    [
      "the match is a waiting record",
      {
        match: {
          ...one,
          items: [{ ...one.items[0], type: "source" as const }],
        },
        hasFile: true,
      },
    ],
  ])("offers no Add my file when %s", (_why, over) => {
    renderPanel(over);
    expect(screen.queryByText(/Add my file/)).toBeNull();
  });

  it("saves it apart", () => {
    const props = renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Save as separate expense" }),
    );
    expect(props.onSeparate).toHaveBeenCalledTimes(1);
  });

  it("says why a file was refused, next to the buttons", () => {
    renderPanel({ match: one, hasFile: true, error: "That file is used." });
    expect(screen.getByText("That file is used.")).toBeTruthy();
  });

  it("for a receipt just read: tells nothing is filled in yet and offers to use it as new", () => {
    const props = renderPanel({ mode: "upload", hasFile: true, match: one });
    expect(
      screen.getByText("Nothing from your receipt is filled in yet."),
    ).toBeTruthy();
    expect(screen.queryByText("Save as separate expense")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Use it as a new expense" }),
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
