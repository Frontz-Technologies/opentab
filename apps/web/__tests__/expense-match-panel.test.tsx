// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { ExpenseMatchPanel } from "@/app/(app)/expenses/new/expense-match-panel";
import type { BillMatch } from "@/app/(app)/expenses/new/expense-match-panel";
import type { Difference } from "@/lib/inbox";

afterEach(cleanup);

const match: BillMatch = {
  kind: "same",
  intro: "introSame",
  items: [
    {
      id: "e1",
      type: "purchase",
      number: "TPY12",
      day: "2026-03-10",
      amount: "124.00",
      currency: "EUR",
      differences: [{ field: "amount", ours: "124.00", theirs: "150.00" }],
    },
    {
      id: "r1",
      type: "source",
      number: "TPY12",
      day: "2026-03-10",
      amount: "130.00",
      currency: "EUR",
      differences: [],
    },
  ],
  more: 2,
};

const one: BillMatch = { ...match, items: [match.items[0]], more: 0 };

/** One match holding exactly the given differences. */
const differing = (differences: Difference[]): BillMatch => ({
  ...one,
  items: [{ ...one.items[0], differences }],
});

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
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
      <ExpenseMatchPanel {...props} />
    </NextIntlClientProvider>,
  );
  return props;
}

describe("ExpenseMatchPanel", () => {
  it("shows the intro, each match and the count of the rest", () => {
    renderPanel();
    expect(screen.getByText("You already have this document.")).toBeTruthy();
    expect(screen.getByText("TPY12 · Mar 10, 2026 · €124,00")).toBeTruthy();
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

  it.each([
    [
      { field: "amount", ours: "124.00", theirs: "150.00" },
      "Amount: you typed €150,00, on record €124,00",
    ],
    [
      { field: "vat", ours: "24.00", theirs: "30.00" },
      "VAT: you typed €30,00, on record €24,00",
    ],
    [
      { field: "currency", ours: "EUR", theirs: "USD" },
      "Currency: you typed USD, on record EUR",
    ],
    [
      { field: "date", ours: "2026-03-10", theirs: "2026-03-12" },
      "Date: you typed Mar 12, 2026, on record Mar 10, 2026",
    ],
    [
      { field: "number", ours: "TPY12", theirs: "TPY13" },
      "Number: you typed TPY13, on record TPY12",
    ],
    [
      { field: "party", ours: "Supplier SA", theirs: "Other SA" },
      "Contact: you typed Other SA, on record Supplier SA",
    ],
  ] as [Difference, string][])(
    "prints the %j line with what was typed first",
    (difference, line) => {
      renderPanel({ match: differing([difference]) });
      expect(screen.getByText(line)).toBeTruthy();
    },
  );

  it("writes each side's amount in its own currency when the currencies differ", () => {
    renderPanel({
      match: differing([
        { field: "currency", ours: "EUR", theirs: "USD" },
        { field: "amount", ours: "124.00", theirs: "150.00" },
      ]),
    });
    expect(
      screen.getByText("Amount: you typed $150,00, on record €124,00"),
    ).toBeTruthy();
  });

  it("says when the value is the receipt's", () => {
    renderPanel({ match: one, fromReceipt: ["amount"] });
    expect(
      screen.getByText("Amount: the receipt says €150,00, on record €124,00"),
    ).toBeTruthy();
  });
});
