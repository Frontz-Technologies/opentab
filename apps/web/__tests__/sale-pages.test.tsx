import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  from: [] as unknown[],
  rows: [{ total: 0 }] as unknown[],
  role: "owner",
  runAction: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/capabilities", () => ({
  runAction: h.runAction,
  contextForWeb: async () => ({}),
  todayFor: () => "2026-12-10",
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test" },
    org: { id: "org1", defaultCurrency: "EUR", countryCode: "GR" },
    role: h.role,
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("next/navigation", () => ({
  notFound: h.notFound,
  redirect: vi.fn(),
}));
vi.mock("@/lib/country", () => ({
  enabledIntegrations: async () => [],
  getCountryProvider: () => ({ code: "GR", integrations: [] }),
  sendOutcome: () => "none",
  generateMyDataQR: async () => "",
}));
vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<object>()),
  isDirectSubmissionEnabled: () => false,
}));
vi.mock("@/lib/invoicing", () => ({
  loadInvoiceCredit: async () => null,
  toSaleRow: (d: { id: string }) => d,
}));
vi.mock("@/app/(app)/documents/user-number-format", () => ({
  getUserNumberFormat: async () => "eu",
}));
// Records every table a query reads; each query resolves to an empty page.
vi.mock("@/lib/db", () => {
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, p) => {
        if (p === "then") return (res: (v: unknown) => void) => res(h.rows);
        if (p === "from") return (t: unknown) => (h.from.push(t), chain());
        return chain();
      },
      apply: () => chain(),
    });
  return { db: chain() };
});

import InvoicesPage from "@/app/(app)/invoices/page";
import InvoiceDetailPage from "@/app/(app)/invoices/[id]/page";
import CreditNotesPage from "@/app/(app)/credit-notes/page";
import CreditNoteDetailPage from "@/app/(app)/credit-notes/[id]/page";
import { SaleList } from "@/app/(app)/invoices/sale-list";
import { SaleListPage } from "@/app/(app)/invoices/sale-list-page";
import { SaleDetailPage } from "@/app/(app)/invoices/[id]/sale-detail-page";

const ID = "11111111-1111-4111-8111-111111111111";
const empty = { ok: true, data: { items: [], total: 0, nextCursor: null } };

beforeEach(() => {
  h.from = [];
  h.rows = [{ total: 0 }];
  h.role = "owner";
  h.runAction.mockReset();
  h.notFound.mockClear();
});

/** Runs the async server components at the top of a returned tree. */
async function expand(node: unknown): Promise<unknown> {
  const el = node as { type: unknown; props: unknown };
  return el.type === SaleListPage || el.type === SaleDetailPage
    ? (el.type as (p: unknown) => Promise<unknown>)(el.props)
    : node;
}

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

describe("the sale pages", () => {
  it("reads the list through the capability and no table", async () => {
    h.runAction.mockResolvedValue(empty);
    const tree = walk(
      await expand(
        await InvoicesPage({
          searchParams: Promise.resolve({ status: "open" }),
        }),
      ),
    );
    expect(tree.some((e) => e.type === SaleList)).toBe(true);
    expect(h.runAction).toHaveBeenCalledWith(
      "search_invoices",
      expect.objectContaining({ view: "open" }),
    );
    expect(h.from).toHaveLength(0);
  });

  it("reads the credit note list through the capability and no table", async () => {
    h.runAction.mockResolvedValue(empty);
    const tree = walk(
      await expand(
        await CreditNotesPage({ searchParams: Promise.resolve({}) }),
      ),
    );
    const list = tree.find((e) => e.type === SaleList);
    expect(list).toBeDefined();
    expect(list?.props.kind).toBe("credit_note");
    expect(h.runAction).toHaveBeenCalledWith(
      "search_credit_notes",
      expect.objectContaining({}),
    );
    expect(h.from).toHaveLength(0);
  });

  it("hides the credit note actions and writing from the read-only role", async () => {
    h.role = "accountant";
    h.runAction.mockResolvedValue(empty);
    const tree = walk(
      await expand(
        await CreditNotesPage({ searchParams: Promise.resolve({}) }),
      ),
    );
    expect(tree.some((e) => e.props.actions !== undefined)).toBe(false);
    const list = tree.find((e) => e.type === SaleList);
    expect(list?.props.canWrite).toBe(false);
  });

  it("shows the last page when the credit note URL asks past the end", async () => {
    h.runAction.mockResolvedValue({
      ok: true,
      data: { items: [], total: 30, nextCursor: null },
    });
    await expand(
      await CreditNotesPage({
        searchParams: Promise.resolve({ page: "9" }),
      }),
    );
    expect(h.runAction).toHaveBeenCalledTimes(2);
    expect(h.runAction.mock.calls[1]![1]).toEqual(
      expect.objectContaining({ offset: 25 }),
    );
  });

  it("offers New and Import to a writer", async () => {
    h.runAction.mockResolvedValue(empty);
    const tree = walk(
      await expand(await InvoicesPage({ searchParams: Promise.resolve({}) })),
    );
    expect(tree.some((e) => e.props.actions !== undefined)).toBe(true);
  });

  it.each(["accountant"])(
    "hides New and Import from the role %s",
    async (role) => {
      h.role = role;
      h.runAction.mockResolvedValue(empty);
      const tree = walk(
        await expand(await InvoicesPage({ searchParams: Promise.resolve({}) })),
      );
      expect(tree.some((e) => e.props.actions !== undefined)).toBe(false);
    },
  );

  it.each([
    [
      "a foreign, deleted or unknown id",
      { ok: false, error: { code: "not_found" } },
    ],
    ["a malformed id", { ok: false, error: { code: "invalid_input" } }],
  ])("gives 404 for %s", async (_n, result) => {
    h.runAction.mockResolvedValue(result);
    await expect(
      InvoiceDetailPage({ params: Promise.resolve({ id: "x" }) }).then(expand),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.runAction).toHaveBeenCalledWith("get_invoice", { id: "x" });
    expect(h.from).toHaveLength(0);
  });
});
