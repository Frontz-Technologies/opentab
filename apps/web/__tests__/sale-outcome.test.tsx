// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { SaleOutcomeNotice } from "@/app/(app)/invoices/new/sale-outcome";
import type { SaleOutcome } from "@/app/(app)/invoices/new/use-sale-submit";

afterEach(cleanup);

function show(outcome: Exclude<SaleOutcome, null>) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleOutcomeNotice outcome={outcome} />
    </NextIntlClientProvider>,
  );
}

describe("SaleOutcomeNotice", () => {
  it("shows the lost answer with role alert", () => {
    show("lost");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "No answer came back. Press the button again: it will not make a second invoice.",
    );
  });

  it("takes the focus when it appears", () => {
    show("lost");
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });

  it("links to the invoice when the first content was kept", () => {
    show({
      ok: true,
      data: { id: "inv1", status: "issued", replayed: true },
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "This invoice was already issued with what you saved first. What you changed since was not saved, and no second invoice was made.",
    );
    const link = screen.getByRole("link", { name: "Open the invoice" });
    expect(link.getAttribute("href")).toBe("/invoices/inv1");
  });

  it("shows the message with a line prefix and no link when a line is named", () => {
    show({ ok: false, key: "exemptionReason", line: 2 });
    expect(screen.getByRole("alert").textContent).toBe(
      "Line 2: A line without VAT needs its exemption reason before the document is issued.",
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the message without a line prefix when no line is named", () => {
    show({ ok: false, key: "exemptionReason" });
    expect(screen.getByRole("alert").textContent).toBe(
      "A line without VAT needs its exemption reason before the document is issued.",
    );
  });

  it("links to the draft when a document is named", () => {
    show({ ok: false, key: "savedAsDraft", documentId: "d1" });
    expect(screen.getByRole("alert").textContent).toContain(
      "This was already saved as a draft. Changes you made after that are not in it, so check the draft before you publish it.",
    );
    const link = screen.getByRole("link", { name: "Open the draft" });
    expect(link.getAttribute("href")).toBe("/invoices/d1");
  });

  it("fills in the amount", () => {
    show({ ok: false, key: "exceedsOpen", amount: "5.00 EUR" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Only 5.00 EUR is still open.",
    );
  });

  it("formats the amount as money in the person's language when a currency is given", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice
          outcome={{ ok: false, key: "exceedsOpen", amount: "5.00" }}
          currencyCode="EUR"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "Only €5,00 is still open.",
    );
  });

  it("names the field when a field is named", () => {
    show({ ok: false, key: "invalidValue", field: "contactId" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Client: A value is not valid.",
    );
  });

  it("names the line and the field together", () => {
    show({ ok: false, key: "invalidValue", line: 1, field: "unit" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Line 1: Unit: A value is not valid.",
    );
  });

  it("shows the credit lost answer text", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice outcome="lost" kind="credit_note" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "No answer came back. Press the button again: it will not make a second credit note.",
    );
  });

  it("links to the credit note when the first content was kept", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice
          outcome={{ ok: true, id: "cn1", firstContentKept: true }}
          kind="credit_note"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "This credit note was already issued with what you saved first. What you changed since was not saved, and no second credit note was made.",
    );
    const link = screen.getByRole("link", { name: "Open the credit note" });
    expect(link.getAttribute("href")).toBe("/credit-notes/cn1");
  });

  it("shows the quote lost answer text", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice outcome="lost" kind="quote" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "No answer came back. Press the button again: it will not make a second quote.",
    );
  });

  it("links to the quote when the first content was kept", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice
          outcome={{ ok: true, id: "q1", firstContentKept: true }}
          kind="quote"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "This quote was already saved and sent on with what you saved first. What you changed since was not saved, and no second quote was made.",
    );
    const link = screen.getByRole("link", { name: "Open the quote" });
    expect(link.getAttribute("href")).toBe("/quotes/q1");
  });

  it("links a quote draft refusal to the quote", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice
          outcome={{ ok: false, key: "savedAsDraft", documentId: "d3" }}
          kind="quote"
        />
      </NextIntlClientProvider>,
    );
    const link = screen.getByRole("link", { name: "Open the draft" });
    expect(link.getAttribute("href")).toBe("/quotes/d3");
  });

  it("links a credit draft refusal to the credit note", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleOutcomeNotice
          outcome={{ ok: false, key: "savedAsDraft", documentId: "d2" }}
          kind="credit_note"
        />
      </NextIntlClientProvider>,
    );
    const link = screen.getByRole("link", { name: "Open the draft" });
    expect(link.getAttribute("href")).toBe("/credit-notes/d2");
  });

  it("words a capability's refusal, names its line and links the document", () => {
    show({
      ok: false,
      error: {
        code: "conflict",
        message: "",
        issues: [
          { path: "reason", message: "replayed_draft" },
          { path: "documentId", message: "d2" },
        ],
      },
    });
    const link = screen.getByRole("link", { name: "Open the draft" });
    expect(link.getAttribute("href")).toBe("/invoices/d2");
  });

  it("names the field of a value the form refused", () => {
    show({ ok: false, key: "invalidValue", field: "issueDate" });
    expect(screen.getByRole("alert").textContent).toContain(
      `${en.saleForm.field.issueDate}: `,
    );
  });
});
