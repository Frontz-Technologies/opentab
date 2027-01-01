import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner",
  session: true,
  countryCode: "GR",
  vatRegistered: null as boolean | null,
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("@/lib/session", () => ({
  getSession: async () =>
    h.session
      ? {
          user: { id: "u1", name: "U", email: "u@example.test" },
          org: {
            id: "org1",
            defaultCurrency: "EUR",
            countryCode: h.countryCode,
            vatRegistered: h.vatRegistered,
          },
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
vi.mock("@/lib/capabilities", async () => ({ todayFor: () => "2026-12-10" }));
vi.mock("@/lib/web-context", async () => ({
  contextForWeb: async () => ({ db: (await import("@/lib/db")).db }),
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
// Answers every query with no rows, shared or inside a scope.
const { chain } = vi.hoisted(() => {
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, p) => {
        if (p === "then") return (res: (v: unknown) => void) => res([]);
        return chain();
      },
      apply: () => chain(),
    });
  return { chain };
});
vi.mock("@/lib/db", () => ({ db: chain() }));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) => fn(chain()),
}));
vi.mock("@/app/(app)/invoices/new/sale-form", () => ({
  SaleForm: function SaleForm() {
    return null;
  },
}));
vi.mock("@/app/(app)/quotes/new/quote-form", () => ({
  QuoteForm: function QuoteForm() {
    return null;
  },
}));

import NewInvoicePage from "@/app/(app)/invoices/new/page";
import { SaleForm } from "@/app/(app)/invoices/new/sale-form";
import NewQuotePage from "@/app/(app)/quotes/new/page";
import { QuoteForm } from "@/app/(app)/quotes/new/quote-form";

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
  h.role = "owner";
  h.session = true;
  h.countryCode = "GR";
  h.vatRegistered = null;
  h.redirect.mockClear();
});

describe("NewInvoicePage", () => {
  it("renders the sale form for a writer", async () => {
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
  });

  it("redirects a read-only accountant to the list", async () => {
    h.role = "accountant";
    await expect(NewInvoicePage()).rejects.toThrow("REDIRECT:/invoices");
  });

  it("renders the sale form for a member", async () => {
    h.role = "member";
    const tree = walk(await NewInvoicePage());
    expect(h.redirect).not.toHaveBeenCalled();
    expect(tree.some((e) => e.type === SaleForm)).toBe(true);
  });

  it("redirects to the login without a session", async () => {
    h.session = false;
    await expect(NewInvoicePage()).rejects.toThrow("REDIRECT:/login");
  });
});

describe.each([
  ["invoice", NewInvoicePage, SaleForm],
  ["quote", NewQuotePage, QuoteForm],
])("the VAT rate of a new %s line", (_name, Page, Form) => {
  it.each([
    ["DE", null, "19"],
    ["DE", false, "0"],
    ["GR", false, "0"],
  ])("%s, VAT registered %s: %s", async (country, registered, rate) => {
    h.countryCode = country;
    h.vatRegistered = registered;
    const tree = walk(await Page());
    const form = tree.find((e) => e.type === Form);
    expect(form?.props.defaultTaxRate).toBe(rate);
  });
});
