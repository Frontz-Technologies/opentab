// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import { SEND_CHECK_FAILED_CODE } from "@/lib/config";
import el from "../messages/el.json";
import es from "../messages/es.json";
import {
  NOTICE_KEYS,
  SaleDetailView,
} from "@/app/(app)/invoices/[id]/sale-detail-view";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

// The action buttons read the router and call server actions; neither runs here.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  issueInvoice: vi.fn(),
  sendInvoice: vi.fn(),
  voidInvoice: vi.fn(),
  deleteInvoice: vi.fn(),
  restoreInvoice: vi.fn(),
  issueCreditNote: vi.fn(),
  sendCreditNote: vi.fn(),
  voidCreditNote: vi.fn(),
  deleteCreditNote: vi.fn(),
  restoreCreditNote: vi.fn(),
}));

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
    sendWaiting: false,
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
    refusal: null,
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
    view(sale({ sentAt: "2026-11-02T00:00:00.000Z", sendWaiting: true }), {
      sendsToTaxAuthority: true,
    });
    expect(screen.getByText(en.invoices.mydataPending)).toBeTruthy();
  });

  it("does not say Pending for a sent invoice that no job and no attempt belongs to", () => {
    view(sale({ sentAt: "2026-11-02T00:00:00.000Z" }), {
      sendsToTaxAuthority: true,
    });
    expect(screen.queryByText(en.invoices.mydataPending)).toBeNull();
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

  it("warns once about a void invoice whose copy may be valid, and the text says to check first", () => {
    view(
      sale({
        status: "void",
        notices: ["maybe_valid_at_tax_authority"],
        submissions: [
          sub({ status: "cancelling", externalId: null, unclear: true }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText(en.invoices.maybeValidAtAuthority)).toBeTruthy();
    expect(en.invoices.maybeValidAtAuthority).toMatch(
      /before you issue a new one/,
    );
  });

  it("calls a send with no clear answer unclear, never failed", () => {
    view(
      sale({
        submissions: [
          sub({ status: "failed", unclear: true, externalId: null }),
        ],
      }),
      {
        sendsToTaxAuthority: true,
      },
    );
    expect(screen.getByText(en.invoices.mydataUnclear)).toBeTruthy();
    expect(screen.queryByText(en.invoices.mydataFailed)).toBeNull();
  });

  it("gives a refused send its error and the document type", () => {
    view(
      sale({
        typeCode: "1.1",
        submissions: [
          sub({ status: "failed", errorCode: "BAD_VAT", externalId: null }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getByText(en.invoices.mydataFailed)).toBeTruthy();
    expect(screen.getByText(/BAD_VAT/)).toBeTruthy();
    expect(screen.getByText(/1\.1/)).toBeTruthy();
  });

  it("gives a failed send the existing text of its stored error code", () => {
    view(
      sale({
        submissions: [
          sub({
            status: "failed",
            errorCode: SEND_CHECK_FAILED_CODE,
            externalId: null,
          }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getByText(en.invoices.sendCheckFailed)).toBeTruthy();
  });

  it("shows the refusal text with its line numbers when there is no error code", () => {
    view(
      sale({
        submissions: [
          sub({
            status: "failed",
            refusal: "vat:exemption_required:2,5",
            externalId: null,
          }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.getByText(/on line 2, 5/)).toBeTruthy();
  });

  it("shows no refusal text when the refusal is unknown", () => {
    view(
      sale({
        submissions: [
          sub({ status: "failed", externalId: null, refusal: null }),
        ],
      }),
      { sendsToTaxAuthority: true },
    );
    expect(screen.queryByText(/0% VAT without/)).toBeNull();
  });

  it("shows what was paid and what is open under the total, partly paid", () => {
    view(
      sale({
        totals: { ...totals, paidTotal: "50.00" },
        openBalance: "74.00",
        paymentState: "partly_paid",
      }),
    );
    expect(
      screen.getByText(en.invoices.paidLabel).parentElement?.textContent,
    ).toMatch(/50/);
    expect(
      screen.getByText(en.invoices.openBalanceLabel).parentElement?.textContent,
    ).toMatch(/74/);
  });

  it("shows the amount payable when withholding makes it differ, and the rate of the VAT line", () => {
    view(
      sale({
        totals: {
          ...totals,
          withholdingTotal: "20.00",
          payableTotal: "104.00",
        },
        lines: [
          {
            ...sale().lines[0],
            taxes: [
              {
                ...sale().lines[0].taxes[0],
                taxType: "withholding",
                rate: "20",
              },
              { ...sale().lines[0].taxes[0], taxType: "vat", rate: "24" },
            ],
          },
        ],
      }),
    );
    expect(
      screen.getByText(en.invoices.payableLabel).parentElement?.textContent,
    ).toMatch(/104/);
    expect(
      screen.getByText(en.invoices.withholdingLabel).parentElement?.textContent,
    ).toMatch(/20/);
    expect(screen.getByText(/^24/)).toBeTruthy();
    expect(screen.queryByText(/^20%/)).toBeNull();
  });

  describe("the exemption reason under a line without VAT", () => {
    const exemptLine = (code: string | null, text: string | null): SaleDetail =>
      sale({
        lines: [
          {
            ...sale().lines[0],
            taxes: [
              {
                ...sale().lines[0].taxes[0],
                rate: "0",
                categoryCode: "AE",
                exemptionReasonCode: code,
                exemptionReasonText: text,
              },
            ],
          },
        ],
      });

    it("shows the name of a known code, then the stored text", () => {
      view(exemptLine("VATEX-EU-AE", "Article 44"));
      expect(
        screen.getByText(`${en.vatExemption.reason.reverseCharge}, Article 44`),
      ).toBeTruthy();
    });

    it("shows a code that is not in the list as stored", () => {
      view(exemptLine("VATEX-EU-132", null));
      expect(screen.getByText("VATEX-EU-132")).toBeTruthy();
    });

    it("shows only the stored text when there is no code", () => {
      view(exemptLine(null, "Article 22"));
      expect(screen.getByText("Article 22")).toBeTruthy();
    });

    it("shows no reason paragraph without code and text", () => {
      view(sale());
      expect(
        screen.queryByText(en.vatExemption.reason.reverseCharge),
      ).toBeNull();
      expect(screen.queryByText(/Article/)).toBeNull();
    });
  });

  it("names the address of an issued invoice in its order, whatever order the stored object has", () => {
    view(
      sale({
        counterpartyDetails: {
          city: "Athens",
          region: "Attica",
          postalCode: "10563",
          addressLine1: "Ermou 1",
        },
      }),
    );
    expect(screen.getByText("Ermou 1, Athens, 10563, Attica")).toBeTruthy();
  });

  it("says an issued invoice was issued without a tax ID, and a draft that its client has none", () => {
    view(
      sale({
        counterpartyTaxId: null,
        notices: ["counterparty_tax_id_missing"],
      }),
    );
    expect(screen.getByText(en.invoices.issuedNoTaxIdNotice)).toBeTruthy();
    cleanup();
    view(
      sale({
        status: "draft",
        number: null,
        notices: ["counterparty_tax_id_missing"],
      }),
    );
    expect(screen.getByText(en.invoices.noTaxIdNotice)).toBeTruthy();
  });

  it("does not strike out the word Cancelled of a cancelled payment, only its date and amount", () => {
    view(
      sale({
        payments: [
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
    const struck = (el: HTMLElement) => !!el.closest(".line-through");
    expect(struck(screen.getByText("2026-11-06"))).toBe(true);
    expect(struck(screen.getByText(en.invoices.paymentCancelled))).toBe(false);
  });

  it("lists the part of a payment that pays this invoice, not the whole payment", () => {
    view(
      sale({
        payments: [
          {
            paymentId: ID,
            paidOn: "2026-11-05",
            amount: "50.00",
            paymentAmount: "80.00",
            currencyCode: "EUR",
            meansCode: null,
            reference: null,
            voidedAt: null,
          },
        ],
      }),
    );
    const row = screen.getByText("2026-11-05").closest("tr")!;
    expect(row.textContent).toMatch(/50/);
    expect(row.textContent).not.toMatch(/80/);
  });

  const creditLink = (over: Record<string, unknown>) => ({
    type: "credits",
    direction: "to",
    documentId: CN,
    kind: "credit_note",
    number: "C-1",
    amount: "24.80",
    status: "issued",
    issueDate: "2026-11-10",
    taxInclusiveTotal: "40.00",
    payableTotal: "40.00",
    currencyCode: "EUR",
    ...over,
  });
  const section = () =>
    screen.getByRole("region", { name: en.invoices.creditSectionTitle });

  it("shows the open balance of the invoice in the credit section, not its payable total", () => {
    view(
      sale({
        credited: "24.80",
        openBalance: "99.20",
        links: [creditLink({})],
      }),
    );
    const open = within(section()).getByText(en.invoices.creditOpenBalance);
    expect(open.parentElement?.textContent).toMatch(/99[.,]20/);
    expect(open.parentElement?.textContent).not.toMatch(/124/);
  });

  it("warns when the credit notes add up to more than the invoice", () => {
    view(
      sale({
        credited: "130.00",
        openBalance: "0.00",
        links: [creditLink({ amount: "130.00" })],
      }),
    );
    expect(within(section()).getByRole("alert").textContent).toMatch(/6[.,]00/);
    expect(within(section()).getByRole("alert").textContent).toMatch(/€|EUR/);
  });

  it("says the amount is unknown for a credit link without one, instead of the credit note's total", () => {
    view(sale({ credited: "0.00", links: [creditLink({ amount: null })] }));
    expect(
      within(section()).getByText(en.invoices.creditAmountUnknownRow),
    ).toBeTruthy();
    expect(within(section()).queryByText(/40/)).toBeNull();
  });
  it("keeps a MARK visible when sending is switched off", () => {
    view(sale({ submissions: [sub({})] }), { sendsToTaxAuthority: false });
    expect(
      screen.getByText(en.invoices.mydataReported, { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText("400001")).toBeTruthy();
  });

  it("has a text in every language for each notice it names, and for the issued tax ID text", () => {
    const creditOnly = new Set(["creditPartlyUnlinked"]);
    for (const m of [en, el, es]) {
      for (const key of [
        ...Object.values(NOTICE_KEYS),
        "issuedNoTaxIdNotice",
      ]) {
        expect(
          (m.creditNotes as unknown as Record<string, string>)[key],
          key,
        ).toBeTruthy();
        if (!creditOnly.has(key)) {
          expect(
            (m.invoices as unknown as Record<string, string>)[key],
            key,
          ).toBeTruthy();
        }
      }
    }
  });

  describe("the credit note detail", () => {
    const cnSale = (over: Record<string, unknown> = {}) =>
      sale({ kind: "credit_note", number: "CN-0001", dueDate: null, ...over });

    it("shows the invoice it credits, the reason and the note, with the credit note's own links and texts", () => {
      view(
        cnSale({
          reason: "discount",
          reasonNote: "Agreed later",
          links: [
            {
              type: "credits",
              direction: "from",
              documentId: CN,
              number: "A-7",
              amount: "62.00",
              currencyCode: "EUR",
              status: "issued",
              issueDate: "2026-11-02",
            },
          ],
        }),
      );
      expect(
        screen.getByRole("link", { name: "A-7" }).getAttribute("href"),
      ).toBe(`/invoices/${CN}`);
      expect(screen.getByText(en.creditNotes.reasonDiscount)).toBeTruthy();
      expect(screen.getByText("Agreed later")).toBeTruthy();
      expect(document.querySelector('a[href="/credit-notes"]')).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: en.invoices.downloadPdf })
          .getAttribute("href"),
      ).toBe(`/api/credit-notes/${ID}/pdf`);
      expect(screen.queryByText(en.invoices.dueDate)).toBeNull();
      expect(screen.queryByText(en.invoices.paymentsTitle)).toBeNull();
      expect(screen.queryByText(en.invoices.openBalanceLabel)).toBeNull();
    });

    it("names the state and the notice in the credit note's own text", () => {
      view(cnSale({ status: "void", notices: ["valid_at_tax_authority"] }));
      expect(
        screen.getAllByText(en.creditNotes.statusCancelled).length,
      ).toBeGreaterThan(0);
      expect(screen.getByText(en.creditNotes.validAtAuthority)).toBeTruthy();
    });

    it("shows an unknown reason word as stored, and no card without a link, reason or note", () => {
      view(cnSale({ reason: "loyalty" }));
      expect(screen.getByText("loyalty")).toBeTruthy();
      cleanup();
      view(cnSale());
      expect(screen.queryByText(en.creditNotes.creditsInvoice)).toBeNull();
      expect(screen.queryByText(en.creditNotes.reason)).toBeNull();
      expect(screen.queryByText(en.creditNotes.reasonNote)).toBeNull();
    });

    it("links the activity CSV of the credit note itself", () => {
      view(cnSale());
      expect(
        screen
          .getByRole("link", { name: en.invoices.downloadActivityCsv })
          .getAttribute("href"),
      ).toBe(`/api/credit-notes/${ID}/activity.csv`);
    });

    it("names a draft with the credit note draft text, not the invoice one", () => {
      view(cnSale({ status: "draft", number: null }));
      expect(screen.getByText(en.creditNotes.draftHeading)).toBeTruthy();
      expect(screen.queryByText(en.invoices.draftHeading)).toBeNull();
    });

    it("says a credit note issued elsewhere cannot be changed here, and shows no payment text", () => {
      view(cnSale({ issuer: "external" }));
      expect(screen.getByText(en.saleErrors.issuedElsewhere)).toBeTruthy();
      expect(screen.queryByText(/payments/i)).toBeNull();
    });

    it("still says an invoice issued elsewhere can take payments here", () => {
      view(sale({ issuer: "external" }));
      expect(screen.getByText(en.invoices.issuedElsewhereNote)).toBeTruthy();
    });
  });

  describe("the quote detail", () => {
    const quote = (over: Record<string, unknown> = {}) =>
      sale({
        kind: "quote",
        status: "sent",
        number: "Q-0001",
        dueDate: null,
        openBalance: null,
        validUntil: "2026-11-30",
        ...over,
      });

    it("shows the valid-until day, the lines and the totals", () => {
      view(quote());
      expect(screen.getByText(new RegExp(en.quotes.validUntil))).toBeTruthy();
      expect(screen.getByText("2026-11-30")).toBeTruthy();
      expect(screen.getByText("Work")).toBeTruthy();
      expect(
        screen
          .getAllByText(en.invoices.totalAmount)
          .some((el) => /124/.test(el.parentElement?.textContent ?? "")),
      ).toBe(true);
    });

    it("names a draft with the quote draft text", () => {
      view(quote({ status: "draft", number: null }));
      expect(screen.getByText(en.quotes.draftHeading)).toBeTruthy();
    });

    it("has no PDF link, no payments card and no myDATA", () => {
      view(
        quote({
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
          ],
          submissions: [
            {
              integration: "mydata",
              status: "confirmed",
              externalId: "400001",
              qrUrl: null,
              errorCode: null,
              refusal: null,
              unclear: false,
              current: true,
              submittedAt: "2026-11-02T00:00:00.000Z",
            },
          ],
        }),
        { sendsToTaxAuthority: true },
      );
      expect(
        screen.queryByRole("link", { name: en.invoices.downloadPdf }),
      ).toBeNull();
      expect(
        screen.queryByRole("link", { name: en.invoices.downloadActivityCsv }),
      ).toBeNull();
      expect(screen.queryByText(en.invoices.paymentsTitle)).toBeNull();
      expect(screen.queryByText(en.invoices.mydataConfirmed)).toBeNull();
      expect(screen.queryByText("400001")).toBeNull();
    });
  });

  // The former quote page test: amounts follow the number format of the settings.
  it("shows the quote's amounts in the number format of the settings", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NumberFormatProvider value="eu">
          <SaleDetailView
            sale={sale({
              kind: "quote",
              status: "sent",
              currencyCode: "USD",
              totals: { ...totals, payableTotal: "3061.56" },
              lines: [
                {
                  ...sale().lines[0],
                  quantity: "1.5000",
                  unitPrice: "1234.50",
                  netAmount: "2469.00",
                },
              ],
            })}
            baseCurrency="EUR"
            sendsToTaxAuthority={false}
            qr={null}
          />
        </NumberFormatProvider>
      </NextIntlClientProvider>,
    );
    const text = container.textContent ?? "";
    for (const shown of ["$1.234,50", "$2.469,00", "$3.061,56", "1,5"]) {
      expect(text).toContain(shown);
    }
    expect(text).not.toContain("1.5000");
    expect(text).not.toContain("€1.234,50");
  });
});
