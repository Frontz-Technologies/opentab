import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  kinds: [] as string[],
  role: "owner",
  session: true,
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("@/lib/documents", () => ({
  get DOCUMENT_READ_KINDS() {
    return h.kinds;
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () =>
    h.session
      ? {
          user: { id: "u1", name: "U", email: "u@example.test" },
          org: { id: "org1", defaultCurrency: "EUR", countryCode: "GR" },
          role: h.role,
        }
      : null,
}));
vi.mock("next/navigation", () => ({
  redirect: h.redirect,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({}),
  todayFor: () => "2026-12-10",
}));
vi.mock("@/lib/country", () => ({
  getCountryProvider: () => ({ getDefaultVatRate: () => 24 }),
}));
// Reads resolve to an empty result.
vi.mock("@/lib/contacts", () => {
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, p) => {
        if (p === "then") return (res: (v: unknown) => void) => res([]);
        return chain();
      },
      apply: () => chain(),
    });
  return {
    selectContactsWithVat: () => chain(),
    withVatNumber: (x: unknown) => x,
  };
});
vi.mock("@/lib/db", () => {
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, p) => {
        if (p === "then") return (res: (v: unknown) => void) => res([]);
        return chain();
      },
      apply: () => chain(),
    });
  return { db: chain() };
});
vi.mock("@/app/(app)/invoices/new/sale-form", () => ({
  SaleForm: function SaleForm() {
    return null;
  },
}));
vi.mock("@/app/(app)/invoices/new/invoice-form", () => ({
  InvoiceForm: function InvoiceForm() {
    return null;
  },
}));

import NewInvoicePage from "@/app/(app)/invoices/new/page";
import { SaleForm } from "@/app/(app)/invoices/new/sale-form";
import { InvoiceForm } from "@/app/(app)/invoices/new/invoice-form";

/** The elements of a returned tree, depth first. */
function walk(
  node: unknown,
  out: { type: unknown; props: Record<string, unknown> }[] = [],
) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node as never);
    walk((node as { props: { children?: unknown } }).props.children, out);
  }
  return out;
}

beforeEach(() => {
  h.kinds = [];
  h.role = "owner";
  h.session = true;
  h.redirect.mockClear();
});

describe("NewInvoicePage", () => {
  it("renders the old form with the switch off", async () => {
    const tree = walk(await NewInvoicePage());
    const old = tree.find((e) => e.type === InvoiceForm);
    expect(old).toBeDefined();
    expect(old?.props).toMatchObject({
      defaultCurrency: "EUR",
      defaultTaxRate: "24",
      today: "2026-12-10",
    });
    expect(tree.some((e) => e.type === SaleForm)).toBe(false);
  });

  it("renders the sale form for a writer with the switch on", async () => {
    h.kinds = ["invoice"];
    const tree = walk(await NewInvoicePage());
    const sale = tree.find((e) => e.type === SaleForm);
    expect(sale).toBeDefined();
    expect(sale?.props).toMatchObject({
      baseCurrency: "EUR",
      defaultTaxRate: "24",
      today: "2026-12-10",
      contacts: [],
      products: [],
    });
    expect(tree.some((e) => e.type === InvoiceForm)).toBe(false);
  });

  it("redirects a read-only accountant to the list with the switch on", async () => {
    h.kinds = ["invoice"];
    h.role = "accountant";
    await expect(NewInvoicePage()).rejects.toThrow("REDIRECT:/invoices");
  });

  it("renders the sale form for a member with the switch on", async () => {
    h.kinds = ["invoice"];
    h.role = "member";
    const tree = walk(await NewInvoicePage());
    expect(h.redirect).not.toHaveBeenCalled();
    expect(tree.some((e) => e.type === SaleForm)).toBe(true);
  });

  it("keeps the old form and does not redirect an accountant with the switch off", async () => {
    h.role = "accountant";
    const tree = walk(await NewInvoicePage());
    expect(h.redirect).not.toHaveBeenCalled();
    expect(tree.some((e) => e.type === InvoiceForm)).toBe(true);
  });

  it("redirects to the login without a session", async () => {
    h.session = false;
    await expect(NewInvoicePage()).rejects.toThrow("REDIRECT:/login");
  });
});
