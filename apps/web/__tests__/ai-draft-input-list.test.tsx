// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import {
  DraftInputList,
  SHOWN_INPUT_KEYS,
  SHOWN_LINE_KEYS,
} from "../components/ai/draft-input-list";

const line = (over = {}) => ({
  name: "Logo design",
  quantity: 3,
  unitPrice: 50,
  taxRate: 24,
  ...over,
});

function show(
  toolName: string,
  input: unknown,
  { numberFormat = "us", messages = en, locale = "en" } = {},
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <NumberFormatProvider value={numberFormat}>
        <DraftInputList toolName={toolName} input={input} />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
}
const text = () => document.body.textContent ?? "";

describe("DraftInputList: an invoice", () => {
  afterEach(cleanup);
  const invoice = {
    contactId: "c-1",
    issueDate: "2026-07-15",
    dueDate: "2026-08-14",
    currencyCode: "EUR",
    usesInclusiveTax: false,
    notes: "Thanks <b>a lot</b>",
    terms: "Net 30",
    items: [line()],
  };

  it("lists each line with quantity, price and VAT rate, as stored", () => {
    show("createDraftInvoice", invoice);
    const item = screen
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("Logo design"))!;
    expect(item.textContent).toBe("Logo design: 3 × €50.00, VAT 24%");
    expect(item.querySelector("bdi")?.textContent).toBe("Logo design");
  });

  it("shows dates, notes, terms and whether prices include VAT", () => {
    show("createDraftInvoice", invoice);
    expect(text()).toContain("Issue date: 2026-07-15");
    expect(text()).toContain("Due date: 2026-08-14");
    expect(text()).toContain("Prices exclude VAT");
    expect(text()).toContain("Notes: Thanks <b>a lot</b>");
    expect(text()).toContain("Terms: Net 30");
    show("createDraftInvoice", { ...invoice, usesInclusiveTax: true });
    expect(text()).toContain("Prices include VAT");
  });

  it("calculates nothing: no total, no line amount", () => {
    show("createDraftInvoice", invoice);
    expect(text()).not.toMatch(/150|total|subtotal/i);
  });

  it("writes numbers in the user's format, and the quantity as stored", () => {
    show(
      "createDraftInvoice",
      { ...invoice, items: [line({ quantity: "2.5", unitPrice: "1234.5" })] },
      { numberFormat: "eu" },
    );
    expect(text()).toContain("2,5 × €1.234,50, VAT 24%");
  });

  it("shows a currency it cannot format, and a value that is no number, as sent", () => {
    show("createDraftInvoice", {
      ...invoice,
      currencyCode: "XXQ",
      items: [line({ unitPrice: "abc" })],
    });
    expect(text()).toContain("abc XXQ");
  });

  it("shows a line description and unit when set", () => {
    show("createDraftInvoice", {
      ...invoice,
      items: [line({ description: "Three variants", unit: "pcs" })],
    });
    expect(text()).toContain("3 pcs");
    expect(text()).toContain("Three variants");
  });
});

describe("DraftInputList: an expense", () => {
  afterEach(cleanup);

  it("shows its date, payment date, supplier invoice number, description and notes", () => {
    show("createDraftExpense", {
      expenseDate: "2026-07-01",
      paymentDate: "2026-07-03",
      supplierInvoiceNumber: "INV-9",
      description: "Printer paper",
      notes: "Urgent",
      currencyCode: "USD",
      usesInclusiveTax: true,
      items: [line({ name: "Paper" })],
    });
    for (const part of [
      "Expense date: 2026-07-01",
      "Payment date: 2026-07-03",
      "Supplier invoice number: INV-9",
      "Description: Printer paper",
      "Notes: Urgent",
      "Prices include VAT",
      "Paper: 3 × $50.00, VAT 24%",
    ])
      expect(text()).toContain(part);
  });

  it("leaves out what is not set", () => {
    show("createDraftExpense", {
      expenseDate: "2026-07-01",
      items: [line()],
    });
    expect(text()).not.toMatch(/Payment date|Notes|Description|Due date/);
  });
});

describe("DraftInputList: many lines", () => {
  afterEach(cleanup);
  const many = Array.from({ length: 8 }, (_, i) =>
    line({ name: `Item ${i + 1}` }),
  );

  it("shows the first 5, and a button that shows the rest and says so", () => {
    show("createDraftInvoice", { issueDate: "2026-07-15", items: many });
    expect(text()).toContain("Item 5:");
    expect(text()).not.toContain("Item 6:");
    const button = screen.getByRole("button", { name: "Show 3 more lines" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(text()).toContain("Item 8:");
    const open = screen.getByRole("button", { name: "Show the first 5 only" });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement === open || open === button).toBe(true);
  });

  it("has no button for 5 lines or fewer", () => {
    show("createDraftInvoice", {
      issueDate: "2026-07-15",
      items: many.slice(0, 5),
    });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the list of lines", () => {
    show("createDraftInvoice", { issueDate: "2026-07-15", items: many });
    expect(screen.getByRole("list", { name: "Lines" })).toBeTruthy();
  });
});

describe("DraftInputList: input of any shape", () => {
  afterEach(cleanup);
  it("shows nothing for no items, and does not throw on junk", () => {
    show("createDraftInvoice", null);
    show("createDraftInvoice", { items: "x" });
    show("createDraftInvoice", { items: [null, 3, { name: 5 }] });
    expect(text()).not.toContain("undefined");
  });
});

describe("DraftInputList: every language has the keys", () => {
  afterEach(cleanup);
  it.each([
    ["el", el],
    ["es", es],
  ] as const)("renders in %s with no missing key", (locale, messages) => {
    show(
      "createDraftInvoice",
      {
        issueDate: "2026-07-15",
        dueDate: "2026-08-14",
        notes: "n",
        terms: "t",
        items: Array.from({ length: 7 }, () => line()),
      },
      { messages: messages as typeof en, locale },
    );
    expect(text()).not.toMatch(/ai\.approval|\{|\}/);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  });
});

describe("DraftInputList: every key it claims to show is shown", () => {
  afterEach(cleanup);
  const SKIP = new Set([
    "items",
    "usesInclusiveTax",
    "currencyCode",
    "contactId",
    "contactName",
    "contactVatNumber",
  ]);

  it.each(["createDraftInvoice", "createDraftExpense"] as const)(
    "%s: a value in each text key reaches the screen",
    (name) => {
      const input: Record<string, unknown> = {
        currencyCode: "ZZZ",
        items: [
          {
            name: "S-name",
            description: "S-description",
            unit: "S-unit",
            quantity: "7",
            unitPrice: "123",
            taxRate: "19",
          },
        ],
      };
      for (const key of SHOWN_INPUT_KEYS[name])
        if (!SKIP.has(key)) input[key] = `S-${key}`;
      show(name, input);
      for (const key of SHOWN_INPUT_KEYS[name])
        if (!SKIP.has(key)) expect(text(), key).toContain(`S-${key}`);
      const textKeys = SHOWN_LINE_KEYS[name].filter((k) =>
        ["name", "description", "unit"].includes(k),
      );
      for (const key of textKeys) expect(text(), key).toContain(`S-${key}`);
      expect(text()).toContain("ZZZ");
      expect(text()).toContain("19");
    },
  );
});
