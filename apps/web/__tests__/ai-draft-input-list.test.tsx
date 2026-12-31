// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

describe("DraftInputList: nothing is left behind", () => {
  afterEach(cleanup);
  const many = Array.from({ length: 8 }, (_, i) =>
    line({ name: `Item ${i + 1}` }),
  );

  it("shows every line before Approve, with no button to open the rest", () => {
    show("createDraftInvoice", { issueDate: "2026-07-15", items: many });
    expect(text()).toContain("Item 8:");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("list", { name: "Lines" })).toBeTruthy();
  });

  it("marks characters that cannot be seen, in lines and texts", () => {
    show("createDraftInvoice", {
      issueDate: "2026-07-15",
      notes: "a\u200Bb",
      items: [line({ name: "x\u202Ey", description: "d\u00A0e" })],
    });
    expect(text()).toContain("aU+200Bb");
    expect(text()).toContain("xU+202Ey");
    expect(text()).toContain("dU+00A0e");
  });

  it("marks them in the unit and in every value shown as sent", () => {
    show("createDraftInvoice", {
      issueDate: "20\u202E26",
      currencyCode: "X\u202EQ",
      items: [
        line({
          unit: "p\u202Es",
          quantity: "1\u202E2",
          unitPrice: "3\u202E4",
          taxRate: "5\u202E6",
        }),
      ],
    });
    for (const marked of ["pU+202Es", "1U+202E2", "3U+202E4", "5U+202E6"]) {
      expect(text()).toContain(marked);
    }
    expect(text()).toContain("XU+202EQ");
    expect(text()).toContain("20U+202E26");
    expect(text()).not.toContain("\u202E");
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
        items: [line()],
      },
      { messages: messages as typeof en, locale },
    );
    expect(text()).not.toMatch(/ai\.approval|\{|\}/);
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

  it.each(["createDraftInvoice"] as const)(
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
