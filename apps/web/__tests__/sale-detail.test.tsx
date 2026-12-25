// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { SaleDetailView } from "@/app/(app)/invoices/[id]/sale-detail-view";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

afterEach(cleanup);

const ID = "11111111-1111-4111-8111-111111111111";
const CN = "22222222-2222-4222-8222-222222222222";
const totals = {
  lineNetTotal: "100.00",
  taxExclusiveTotal: "100.00",
  vatTotal: "24.00",
  taxInclusiveTotal: "124.00",
  withholdingTotal: "0.00",
  otherTaxTotal: "0.00",
  payableTotal: "124.00",
  paidTotal: "0.00",
};

const sale = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    kind: "invoice",
    status: "issued",
    number: "A-7",
    contactId: null,
    contactName: "Acme today",
    counterpartyName: "Acme Ltd",
    issueDate: "2026-11-01",
    dueDate: "2026-11-30",
    currencyCode: "EUR",
    exchangeRate: "1.000000",
    issuer: "opentab",
    sentAt: null,
    totals,
    openBalance: "124.00",
    paymentState: "unpaid",
    deletedAt: null,
    allowedActions: [],
    version: "1",
    counterpartyTaxId: "EL123456789",
    counterpartyCountry: "GR",
    counterpartyDetails: null,
    contactEmail: "a@example.test",
    contactPreview: null,
    credited: "0.00",
    notes: "Line one\nZoë Ελλάδα",
    terms: null,
    notices: [],
    links: [],
    payments: [],
    submissions: [],
    lines: [
      {
        id: "l1",
        position: 1,
        name: "Work",
        description: null,
        productId: null,
        unitCode: "HUR",
        quantity: "2",
        unitPrice: "50.00",
        netAmount: "100.00",
        taxes: [
          {
            taxType: "VAT",
            categoryCode: "S",
            rate: "24",
            exemptionReasonCode: null,
            exemptionReasonText: null,
            baseAmount: "100.00",
            amount: "24.00",
          },
        ],
      },
    ],
    ...over,
  }) as unknown as SaleDetail;

function view(s: SaleDetail, props: Record<string, unknown> = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleDetailView
        sale={s}
        baseCurrency="EUR"
        sendsToTaxAuthority={false}
        qr={null}
        {...props}
      />
    </NextIntlClientProvider>,
  );
}

describe("SaleDetailView", () => {
  it("shows the frozen client, the lines and the notes as stored", () => {
    view(sale());
    expect(screen.getByText("Acme Ltd")).toBeTruthy();
    expect(screen.queryByText("Acme today")).toBeNull();
    expect(screen.getByText("A-7")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.getByText(/Zoë Ελλάδα/)).toBeTruthy();
  });

  it("shows a draft with the contact as it is today", () => {
    view(
      sale({
        status: "draft",
        number: null,
        counterpartyName: null,
        counterpartyTaxId: null,
        contactPreview: {
          counterpartyTaxId: "EL999",
          counterpartyCountry: "GR",
          counterpartyDetails: null,
        },
      }),
    );
    expect(screen.getByText("Acme today")).toBeTruthy();
    expect(screen.getByText("EL999")).toBeTruthy();
    expect(screen.getByText(en.invoices.draftHeading)).toBeTruthy();
  });

  it("links the PDF and the history file of a sale issued here", () => {
    view(sale());
    expect(
      screen
        .getByRole("link", { name: en.invoices.downloadPdf })
        .getAttribute("href"),
    ).toBe(`/api/invoices/${ID}/pdf`);
    expect(
      screen
        .getByRole("link", { name: en.invoices.downloadActivityCsv })
        .getAttribute("href"),
    ).toBe(`/api/invoices/${ID}/activity.csv`);
  });

  it("offers no PDF for a sale issued elsewhere and says what can be done", () => {
    view(sale({ issuer: "external" }));
    expect(
      screen.queryByRole("link", { name: en.invoices.downloadPdf }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: en.invoices.downloadActivityCsv }),
    ).toBeTruthy();
    expect(screen.getByText(en.invoices.issuedElsewhereNote)).toBeTruthy();
    expect(screen.queryByText(/read-only/i)).toBeNull();
  });

  it("names the word of the state: sent, paid, cancelled", () => {
    for (const [over, word] of [
      [{ sentAt: "2026-11-02T00:00:00.000Z" }, "Sent"],
      [{ paymentState: "paid", openBalance: "0.00" }, "Paid"],
      [{ status: "void" }, "Cancelled"],
    ] as const) {
      view(sale(over));
      expect(screen.getAllByText(word).length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it("lists payments, a cancelled one marked", () => {
    view(
      sale({
        payments: [
          {
            paymentId: ID,
            paidOn: "2026-11-05",
            amount: "50.00",
            paymentAmount: "50.00",
            currencyCode: "EUR",
            meansCode: null,
            reference: null,
            voidedAt: null,
          },
          {
            paymentId: CN,
            paidOn: "2026-11-06",
            amount: "10.00",
            paymentAmount: "10.00",
            currencyCode: "EUR",
            meansCode: null,
            reference: null,
            voidedAt: "2026-11-07T00:00:00.000Z",
          },
        ],
      }),
    );
    expect(screen.getByText(en.invoices.paymentsTitle)).toBeTruthy();
    expect(screen.getByText("2026-11-05")).toBeTruthy();
    expect(screen.getByText(en.invoices.paymentCancelled)).toBeTruthy();
  });

  it("shows the credit notes of the invoice with the totals", () => {
    view(
      sale({
        credited: "24.80",
        openBalance: "99.20",
        links: [
          {
            type: "credits",
            direction: "to",
            documentId: CN,
            kind: "credit_note",
            number: "C-1",
            amount: "24.80",
            status: "issued",
            issueDate: "2026-11-10",
            taxInclusiveTotal: "24.80",
            payableTotal: "24.80",
            currencyCode: "EUR",
          },
          {
            type: "converts",
            direction: "to",
            documentId: ID,
            kind: "quote",
            number: "Q-1",
            amount: null,
            status: "issued",
            issueDate: "2026-10-10",
            taxInclusiveTotal: "124.00",
            payableTotal: "124.00",
            currencyCode: "EUR",
          },
        ],
      }),
    );
    const section = screen.getByRole("region", {
      name: en.invoices.creditSectionTitle,
    });
    expect(
      within(section).getByRole("link", { name: "C-1" }).getAttribute("href"),
    ).toBe(`/credit-notes/${CN}`);
    expect(within(section).queryByText("Q-1")).toBeNull();
    expect(
      within(section).getByText(en.invoices.creditOpenBalance),
    ).toBeTruthy();
  });

  it("shows no credit section when nothing credits the invoice", () => {
    view(sale());
    expect(
      screen.queryByRole("region", { name: en.invoices.creditSectionTitle }),
    ).toBeNull();
  });

  it("translates every notice and shows no unknown word", () => {
    view(
      sale({
        notices: [
          "valid_at_tax_authority",
          "credit_amount_unknown",
          "something_new",
        ],
      }),
    );
    expect(screen.getByText(en.invoices.validAtAuthority)).toBeTruthy();
    expect(screen.getByText(en.invoices.creditAmountUnknown)).toBeTruthy();
    expect(screen.queryByText("something_new")).toBeNull();
  });

  const sub = (over: Record<string, unknown>) => ({
    integration: "mydata",
    status: "confirmed",
    externalId: "400001",
    qrUrl: null,
    errorCode: null,
    unclear: false,
    current: true,
    submittedAt: "2026-11-02T00:00:00.000Z",
    ...over,
  });

  it("shows the state at the tax authority from the current attempt", () => {
    view(
      sale({
        submissions: [sub({ status: "failed", current: false }), sub({})],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getByText(en.invoices.mydataConfirmed)).toBeTruthy();
    expect(screen.getByText("400001")).toBeTruthy();
  });

  it("says Pending for a sent invoice whose job has no attempt yet", () => {
    view(sale({ sentAt: "2026-11-02T00:00:00.000Z" }), {
      sendsToTaxAuthority: true,
    });
    expect(screen.getByText(en.invoices.mydataPending)).toBeTruthy();
  });

  it("does not say Pending when nothing goes to the tax authority", () => {
    view(sale({ sentAt: "2026-11-02T00:00:00.000Z" }));
    expect(screen.queryByText(en.invoices.mydataPending)).toBeNull();
  });

  it("shows a stated MARK as not checked, with no QR", () => {
    view(
      sale({ submissions: [sub({ status: "stated", externalId: "400009" })] }),
      { sendsToTaxAuthority: true, qr: <i data-testid="qr" /> },
    );
    expect(screen.getByText(en.invoices.mydataStated)).toBeTruthy();
    expect(screen.queryByTestId("qr")).toBeNull();
  });

  it("shows the QR only for a confirmed copy", () => {
    view(sale({ submissions: [sub({})] }), {
      sendsToTaxAuthority: true,
      qr: <i data-testid="qr" />,
    });
    expect(screen.getByTestId("qr")).toBeTruthy();
  });

  it("warns about a void invoice whose send was unclear", () => {
    view(
      sale({
        status: "void",
        submissions: [
          sub({ status: "pending", externalId: null, unclear: true }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getByText(en.invoices.cancelledMaybeSent)).toBeTruthy();
  });

  it("keeps a MARK visible when sending is switched off", () => {
    view(sale({ submissions: [sub({})] }), { sendsToTaxAuthority: false });
    expect(
      screen.getByText(en.invoices.mydataReported, { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText("400001")).toBeTruthy();
  });
});
