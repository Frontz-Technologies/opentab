import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner",
  session: true,
  options: {
    contacts: [],
    products: [],
    baseCurrency: "EUR",
    defaultTaxRate: "24",
    today: "2026-12-10",
  },
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("@/lib/session", () => ({
  getSession: async () => (h.session ? { role: h.role } : null),
}));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("@/lib/web-context", () => ({
  runAction: async () => ({ ok: true, data: h.options }),
}));
vi.mock("@/app/(app)/invoices/new/sale-form", () => ({
  SaleForm: function SaleForm() {
    return null;
  },
}));

import NewInvoicePage from "@/app/(app)/invoices/new/page";
import { SaleForm } from "@/app/(app)/invoices/new/sale-form";
import NewQuotePage from "@/app/(app)/quotes/new/page";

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

const formOf = async (Page: typeof NewInvoicePage) =>
  walk(await Page()).find((e) => e.type === SaleForm);

beforeEach(() => {
  h.role = "owner";
  h.session = true;
  h.redirect.mockClear();
});

describe.each([
  ["invoice", NewInvoicePage, "/invoices"],
  ["quote", NewQuotePage, "/quotes"],
])("the new %s page", (kind, Page, list) => {
  it("renders the form with the read options for a writer", async () => {
    expect((await formOf(Page))?.props).toEqual({ kind, ...h.options });
  });

  it("renders the form for a member", async () => {
    h.role = "member";
    expect(await formOf(Page)).toBeDefined();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it("redirects a read-only accountant to the list", async () => {
    h.role = "accountant";
    await expect(Page()).rejects.toThrow(`REDIRECT:${list}`);
  });

  it("redirects to the login without a session", async () => {
    h.session = false;
    await expect(Page()).rejects.toThrow("REDIRECT:/login");
  });
});
