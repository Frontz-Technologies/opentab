// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { SaleList } from "@/app/(app)/invoices/sale-list";
import { saleBadge } from "@/app/(app)/invoices/sale-state";
import type { SaleRow } from "@/lib/invoicing/sale-row";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
afterEach(() => {
  cleanup();
  push.mockReset();
});

const row = (over: Partial<SaleRow>): SaleRow => ({
  id: "r1",
  number: "A-1",
  name: "Acme Ltd",
  issueDate: "2026-11-01",
  dueDate: "2026-11-30",
  validUntil: null,
  total: "124.00",
  openBalance: "124.00",
  currencyCode: "EUR",
  exchangeRate: "1.000000",
  state: "sent",
  external: false,
  ...over,
});

function renderList(rows: SaleRow[], over = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="eu">
        <SaleList
          rows={rows}
          today="2026-12-10"
          baseCurrency="EUR"
          chip="all"
          q=""
          canWrite
          showMyData={false}
          copyById={{}}
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
}

describe("SaleList", () => {
  it("shows the number, the name and the word of the state", () => {
    renderList([
      row({ id: "a", number: "A-1", state: "paid", openBalance: "0.00" }),
      row({
        id: "b",
        number: null,
        name: "Beta",
        state: "draft",
        dueDate: null,
      }),
    ]);
    expect(screen.getAllByText("A-1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Paid").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Draft").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Beta").length).toBeGreaterThan(0);
  });

  it("calls an unpaid invoice past its due date overdue, and one due today not", () => {
    renderList([
      row({ id: "a", number: "LATE", dueDate: "2026-12-09" }),
      row({ id: "b", number: "TODAY", dueDate: "2026-12-10" }),
      row({
        id: "c",
        number: "FULL",
        dueDate: "2026-12-09",
        state: "paid",
        openBalance: "0.00",
      }),
    ]);
    // the chip, and the badge of one row on desktop and on mobile
    expect(screen.getAllByText("Overdue")).toHaveLength(3);
  });

  it("offers the chips all, draft, open, paid and overdue, not sent", () => {
    renderList([row({})]);
    for (const l of ["All", "Draft", "Open", "Paid", "Overdue"]) {
      expect(
        screen.getByText(l, { selector: "button *, button" }),
      ).toBeTruthy();
    }
    expect(
      screen.queryByText("Sent", { selector: "button *, button" }),
    ).toBeNull();
  });

  it("opens the page of a chip and keeps the search text", () => {
    renderList([row({})], { q: "acme" });
    fireEvent.click(screen.getByText("Open", { selector: "button *, button" }));
    expect(push).toHaveBeenCalledWith("/invoices?status=open&q=acme");
  });

  it("searches the whole list on Enter", () => {
    renderList([row({})]);
    const input = screen.getByPlaceholderText(en.invoices.searchPlaceholder);
    fireEvent.change(input, { target: { value: "beta" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/invoices?q=beta");
  });

  it("links a row to its page and marks a copy from the tax authority", () => {
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "confirmed" },
    });
    expect(
      screen.getAllByRole("link", { name: "A-1" })[0].getAttribute("href"),
    ).toBe("/invoices/abc");
    expect(screen.getAllByLabelText(en.invoices.mydataConfirmed)).toHaveLength(
      2,
    );
  });

  it("says a stated copy is not checked, never confirmed", () => {
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "stated" },
    });
    expect(screen.getAllByLabelText(en.invoices.mydataStated)).toHaveLength(2);
    expect(screen.queryByLabelText(en.invoices.mydataConfirmed)).toBeNull();
  });

  it("shows the empty state with a new-invoice link only to a writer", () => {
    renderList([], { canWrite: true });
    expect(screen.getByText(en.invoices.noInvoices)).toBeTruthy();
    expect(screen.getByRole("link", { name: /New Invoice/ })).toBeTruthy();
    cleanup();
    renderList([], { canWrite: false });
    expect(screen.queryByRole("link", { name: /New Invoice/ })).toBeNull();
  });

  it("says nothing matches when a filter leaves no row", () => {
    renderList([], { chip: "paid" });
    expect(screen.getByText(en.invoices.noResultsMatch)).toBeTruthy();
  });

  it("tells every word of the copy apart: failed is not pending, no clear answer is its own word", () => {
    const words: [string, string][] = [
      ["failed", en.invoices.mydataFailed],
      ["pending", en.invoices.mydataPending],
      ["unclear", en.invoices.mydataUnclear],
      ["cancelled", en.invoices.mydataCancelled],
    ];
    for (const [word, label] of words) {
      renderList([row({ id: "abc" })], {
        showMyData: true,
        copyById: { abc: word },
      });
      expect(screen.getAllByLabelText(label).length, word).toBeGreaterThan(0);
      for (const [other, otherLabel] of words) {
        if (other !== word)
          expect(screen.queryByLabelText(otherLabel), word).toBeNull();
      }
      cleanup();
    }
  });

  it("shows the copy state on a phone card too", () => {
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "unclear" },
    });
    expect(screen.getAllByLabelText(en.invoices.mydataUnclear)).toHaveLength(2);
  });

  it("marks a cancelled invoice whose copy may still be valid, not a good one or a cancelled copy", () => {
    const void_ = {
      id: "abc",
      state: "cancelled",
      openBalance: "0.00",
    } as const;
    for (const word of ["confirmed", "stated", "cancelling", "unclear"]) {
      renderList([row(void_)], { showMyData: true, copyById: { abc: word } });
      expect(
        screen.getAllByText(en.invoices.copyStillAtAuthority).length,
        word,
      ).toBeGreaterThan(0);
      cleanup();
    }
    renderList([row(void_)], {
      showMyData: true,
      copyById: { abc: "cancelled" },
    });
    expect(screen.queryByText(en.invoices.copyStillAtAuthority)).toBeNull();
    cleanup();
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "confirmed" },
    });
    expect(screen.queryByText(en.invoices.copyStillAtAuthority)).toBeNull();
  });

  it("shows what is still open when it differs from the total, and nothing when it does not", () => {
    renderList([
      row({ id: "a", number: "PART", openBalance: "74.00" }),
      row({ id: "b", number: "FULL", openBalance: "124.00" }),
      row({ id: "c", number: "CRED", openBalance: "0.00" }),
      row({ id: "d", number: "PAID", state: "paid", openBalance: "0.00" }),
    ]);
    // PART and CRED, on desktop and on a phone card each
    const open = screen.getAllByTestId("open-balance");
    expect(open).toHaveLength(4);
    expect(open.filter((e) => /74/.test(e.textContent ?? ""))).toHaveLength(2);
    expect(
      open.filter((e) => /\b0[.,]00/.test(e.textContent ?? "")),
    ).toHaveLength(2);
  });

  it("marks an invoice issued elsewhere", () => {
    renderList([row({ id: "e", number: "EXT", external: true })]);
    expect(
      screen.getAllByText(en.invoices.issuedElsewhere).length,
    ).toBeGreaterThan(0);
    cleanup();
    renderList([row({ id: "f" })]);
    expect(screen.queryByText(en.invoices.issuedElsewhere)).toBeNull();
  });

  it("shows a foreign amount in its own currency with the base amount beside it", () => {
    renderList([
      row({ currencyCode: "USD", exchangeRate: "0.920000", total: "100.00" }),
    ]);
    expect(screen.getAllByText(/\$\s?100/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/≈/).length).toBeGreaterThan(0);
  });

  it("has every text the list uses in en, el and es", () => {
    const keys = [
      "filterOpen",
      "mydataStated",
      "mydataUnclear",
      "copyStillAtAuthority",
      "issuedElsewhere",
      "openAmountLabel",
    ];
    for (const m of [en, el, es]) {
      for (const k of keys) {
        expect(
          (m.invoices as unknown as Record<string, string>)[k],
          k,
        ).toBeTruthy();
      }
    }
  });
});

describe("SaleList of credit notes", () => {
  it("links a row to the credit note, has no due date and no open amount, and shows a minus total", () => {
    renderList(
      [
        row({
          id: "cn1",
          state: "published",
          dueDate: null,
          openBalance: "74.00",
        }),
      ],
      { kind: "credit_note" },
    );
    expect(
      screen.getAllByRole("link", { name: "A-1" })[0].getAttribute("href"),
    ).toBe("/credit-notes/cn1");
    expect(screen.queryByText(en.invoices.dueDate)).toBeNull();
    expect(screen.queryByTestId("open-balance")).toBeNull();
    expect(screen.getAllByText(/-[^0-9]*124/).length).toBeGreaterThan(0);
  });

  it("offers the chips All, Draft, Published and Cancelled, and a chip opens its page", () => {
    renderList(
      [row({ state: "published", dueDate: null, openBalance: "0.00" })],
      {
        kind: "credit_note",
      },
    );
    for (const l of ["All", "Draft", "Published", "Cancelled"]) {
      expect(
        screen.getByText(l, { selector: "button *, button" }),
      ).toBeTruthy();
    }
    fireEvent.click(
      screen.getByText("Published", { selector: "button *, button" }),
    );
    expect(push).toHaveBeenCalledWith("/credit-notes?status=issued");
  });

  it("shows the empty state with a new-credit-note link only to a writer", () => {
    renderList([], { kind: "credit_note", canWrite: true });
    expect(screen.getByText(en.creditNotes.noCreditNotes)).toBeTruthy();
    expect(screen.getByRole("link", { name: /New Credit Note/ })).toBeTruthy();
    cleanup();
    renderList([], { kind: "credit_note", canWrite: false });
    expect(screen.queryByRole("link", { name: /New Credit Note/ })).toBeNull();
  });

  it("says nothing matches when a search leaves no row", () => {
    renderList([], { kind: "credit_note", q: "zzz" });
    expect(screen.getByText(en.creditNotes.noResultsMatch)).toBeTruthy();
  });

  it("shows a credit note in a foreign currency minus in both currencies, on the table and the phone card", () => {
    renderList(
      [
        row({
          id: "cn3",
          state: "published",
          dueDate: null,
          openBalance: "0.00",
          currencyCode: "USD",
          exchangeRate: "0.920000",
          total: "124.00",
        }),
      ],
      { kind: "credit_note" },
    );
    expect(screen.getAllByText("-$124,00")).toHaveLength(2);
    expect(screen.getAllByText("-€114,08")).toHaveLength(2);
  });

  it("shows a row as a card too", () => {
    renderList(
      [
        row({
          id: "cn2",
          number: "CN-9",
          state: "published",
          dueDate: null,
          openBalance: "0.00",
        }),
      ],
      { kind: "credit_note" },
    );
    expect(screen.getAllByText("CN-9")).toHaveLength(2);
  });
});

describe("SaleList of quotes", () => {
  it("offers the chips All, Draft, Sent, Accepted, Rejected and Converted", () => {
    renderList([row({ state: "sent", dueDate: null })], { kind: "quote" });
    for (const l of [
      "All",
      "Draft",
      "Sent",
      "Accepted",
      "Rejected",
      "Converted",
    ]) {
      expect(
        screen.getByText(l, { selector: "button *, button" }),
      ).toBeTruthy();
    }
  });

  it("opens the page of a chip and keeps the search text", () => {
    renderList([row({ state: "sent", dueDate: null })], {
      kind: "quote",
      q: "acme",
    });
    fireEvent.click(
      screen.getByText("Accepted", { selector: "button *, button" }),
    );
    expect(push).toHaveBeenCalledWith("/quotes?status=accepted&q=acme");
  });

  it("links a row to the quote page, has no due date and no open amount", () => {
    renderList(
      [
        row({
          id: "q1",
          number: "QTE-1",
          state: "sent",
          dueDate: null,
          openBalance: "74.00",
        }),
      ],
      {
        kind: "quote",
      },
    );
    expect(
      screen.getAllByRole("link", { name: "QTE-1" })[0].getAttribute("href"),
    ).toBe("/quotes/q1");
    expect(screen.queryByText(en.invoices.dueDate)).toBeNull();
    expect(screen.queryByTestId("open-balance")).toBeNull();
  });

  it("shows the empty state with a new-quote link only to a writer", () => {
    renderList([], { kind: "quote", canWrite: true });
    expect(screen.getByText(en.quotes.noQuotes)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /New Quote/ }).getAttribute("href"),
    ).toBe("/quotes/new");
    cleanup();
    renderList([], { kind: "quote", canWrite: false });
    expect(screen.queryByRole("link", { name: /New Quote/ })).toBeNull();
  });

  it("says nothing matches when a search leaves no row", () => {
    renderList([], { kind: "quote", q: "zzz" });
    expect(screen.getByText(en.quotes.noResultsMatch)).toBeTruthy();
  });
});

describe("saleBadge of a quote", () => {
  it("calls a sent quote with no due date sent, never overdue", () => {
    expect(
      saleBadge(
        { state: "sent", openBalance: "124.00", dueDate: null },
        "2026-12-10",
      ),
    ).toBe("sent");
  });

  it.each(["accepted", "rejected", "converted"] as const)(
    "keeps the quote state %s",
    (state) => {
      expect(
        saleBadge(
          { state, openBalance: "124.00", dueDate: "2026-12-01" },
          "2026-12-10",
        ),
      ).toBe(state);
    },
  );

  it("shows a quote's valid-until day in its own column and on the card", () => {
    renderList(
      [row({ dueDate: null, validUntil: "2026-11-30", state: "sent" })],
      { kind: "quote" },
    );
    expect(
      screen.getByRole("columnheader", { name: en.quotes.validUntil }),
    ).toBeTruthy();
    // Once in the table and once on the phone card.
    expect(screen.getAllByText(/2026-11-30/)).toHaveLength(2);
  });

  it("has no valid-until column for invoices", () => {
    renderList([row({})]);
    expect(
      screen.queryByRole("columnheader", { name: en.quotes.validUntil }),
    ).toBeNull();
  });
});
