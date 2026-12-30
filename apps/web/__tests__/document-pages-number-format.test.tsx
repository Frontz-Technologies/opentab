import { describe, expect, it, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { renderToStaticMarkup } from "react-dom/server";

// The document's row and its line, by the table a query reads; any other table is empty.
const h = vi.hoisted(() => ({ document: {}, line: {} }));

vi.mock("@/lib/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  const rowsOf = (table: string) => {
    if (/^(invoice|quote|credit_note)$/.test(table)) return [h.document];
    if (/^(invoice|quote|credit_note)_item$/.test(table)) return [h.line];
    return [];
  };
  const from = (table: Parameters<typeof getTableName>[0]) => {
    const chain: Record<string, unknown> = {};
    for (const step of ["where", "orderBy", "limit"]) {
      chain[step] = () => chain;
    }
    chain.then = (resolve: (rows: unknown[]) => unknown) =>
      resolve(rowsOf(getTableName(table)));
    return chain;
  };
  return { db: { select: () => ({ from }) } };
});
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1" },
    org: { id: "o1", defaultCurrency: "EUR", countryCode: "GR" },
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next-intl", async (original) => ({
  ...(await original<typeof import("next-intl")>()),
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("@/lib/invoicing", () => ({ loadInvoiceCredit: async () => null }));
vi.mock("@/lib/country", async () => ({
  getCountryProvider: () => ({ code: "GR", integrations: [] }),
  enabledIntegrations: async () => [],
  sendOutcome: (await import("@/lib/country/send-outcome")).sendOutcome,
}));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<object>()),
  isDirectSubmissionEnabled: () => false,
}));
vi.mock("@/app/(app)/documents/user-number-format", () => ({
  getUserNumberFormat: async () => "eu",
}));
vi.mock("@/app/(app)/invoices/[id]/invoice-actions", () => ({
  InvoiceActions: () => null,
}));
vi.mock("@/app/(app)/quotes/[id]/quote-actions", () => ({
  QuoteActions: () => null,
}));
vi.mock("@/app/(app)/credit-notes/[id]/credit-note-actions", () => ({
  CreditNoteActions: () => null,
}));
vi.mock("@/app/(app)/credit-notes/[id]/submission-error", () => ({
  SubmissionError: () => null,
}));

import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import InvoicePage from "@/app/(app)/invoices/[id]/page";
import QuotePage from "@/app/(app)/quotes/[id]/page";
import CreditNotePage from "@/app/(app)/credit-notes/[id]/page";

const document = {
  id: "d1",
  status: 1,
  currencyCode: "USD",
  exchangeRate: "1.000000",
  subtotal: "2469.00",
  taxAmount: "592.56",
  total: "3061.56",
  issueDate: "2026-01-10",
  invoiceId: null,
  reason: "return",
};
const line = {
  id: "l1",
  name: "Consulting",
  description: null,
  quantity: "1.5000",
  unit: "h",
  unitPrice: "1234.50",
  taxRate: "24.00",
  lineTotal: "2469.00",
};

async function render(page: (props: never) => Promise<React.ReactNode>) {
  h.document = document;
  h.line = line;
  const params = Promise.resolve({ id: "d1" });
  return renderToStaticMarkup(
    <NumberFormatProvider value="eu">
      {await page({ params } as never)}
    </NumberFormatProvider>,
  );
}

describe.each([
  ["invoice", InvoicePage],
  ["quote", QuotePage],
  ["credit note", CreditNotePage],
])("%s detail page amounts", (name, Page) => {
  it("shows the lines and the totals in the number format of the settings", async () => {
    const html = await render(Page as never);
    expect(html).toContain("$1.234,50");
    expect(html).toContain("$2.469,00");
    expect(html).toContain("$592,56");
    expect(html).not.toContain("€1.234,50");
    expect(html).toContain("1,5");
    expect(html).not.toContain("1.5000");
    expect(html).not.toContain("24.00");
    expect(html).not.toMatch(/>\s*1234\.50\s*</);
    expect(html).not.toMatch(/>\s*2469\.00\s*</);
    expect(html).not.toMatch(/>\s*592\.56\s*</);
    if (!name.includes("credit")) expect(html).toContain("24%");
  });
});
