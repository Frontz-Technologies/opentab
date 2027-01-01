import { describe, it, expect } from "vitest";
import type { Organisation } from "@opentab/db/schema";
import type { SalePdfData } from "@/lib/invoicing";
import { renderInvoiceDataHtml } from "@/lib/invoicing/pdf-template/invoice-pdf-template";

// Minimal stub objects — the renderer only reads a handful of fields, so
// we cast through `unknown` rather than constructing fully-typed rows.
function makeOrg(overrides: Partial<Organisation> = {}): Organisation {
  return {
    name: "Acme Co",
    taxId: "EL123456789",
    addressLine1: "1 Main St",
    city: "Athens",
    postalCode: "10001",
    phone: "+30 210 0000000",
    email: null,
    ...overrides,
  } as unknown as Organisation;
}

const data = {
  number: "INV-001",
  state: "issued",
  issueDate: "2026-05-01",
  dueDate: "2026-05-31",
  currencyCode: "EUR",
  exchangeRate: null,
  party: { name: "Customer Co", email: null, taxId: null, address: null },
  creditedNumbers: [],
  lines: [],
  vatRates: [],
  totals: {
    subtotal: "100.00",
    tax: "24.00",
    total: "124.00",
    withholding: "0.00",
    otherTaxes: "0.00",
    payable: "124.00",
  },
} as unknown as SalePdfData;

const render = (org: Organisation) =>
  renderInvoiceDataHtml({ data, org, footer: [] });

describe("invoice PDF From block — org email line", () => {
  it("emits the org email line in the From block when org.email is set", () => {
    const html = render(makeOrg({ email: "ops@acme.com" }));

    expect(html).toContain("ops@acme.com");
    // Phone must come before email in the From block ordering.
    const phoneIdx = html.indexOf("+30 210 0000000");
    const emailIdx = html.indexOf("ops@acme.com");
    expect(phoneIdx).toBeGreaterThan(-1);
    expect(emailIdx).toBeGreaterThan(phoneIdx);
  });

  it("omits the email line entirely when org.email is null", () => {
    const html = render(makeOrg({ email: null }));

    // The stub's party has no email, so the org From block must contain no
    // '@'.
    expect(html).not.toContain("@");
  });

  it("escapes HTML-meta characters in the email", () => {
    const html = render(makeOrg({ email: 'a"b&c<d>@x.io' }));

    expect(html).toContain("a&quot;b&amp;c&lt;d&gt;@x.io");
    expect(html).not.toContain('a"b&c<d>@x.io');
  });
});
