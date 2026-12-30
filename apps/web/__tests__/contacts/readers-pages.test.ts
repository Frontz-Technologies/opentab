import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { expenses, organisations } from "@opentab/db/schema";
import { insertContact } from "../helpers/contact-tax";
import { setSharedDb } from "../helpers/shared-db-mock";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not found");
  }),
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: vi.fn(async () => ({})),
  todayFor: () => "2026-03-10",
}));
vi.mock("@/lib/ai/settings", () => ({
  isReceiptExtractionEnabled: vi.fn(async () => false),
}));
vi.mock("@/lib/expenses/category-seed", () => ({
  ensureCategoriesSeeded: vi.fn(async () => undefined),
}));
vi.mock("@/lib/expenses", () => ({
  ensureCategoriesSeeded: vi.fn(async () => undefined),
}));
vi.mock("@/lib/expenses/seed-from-source", () => ({
  loadSeedFromSource: vi.fn(async () => null),
}));
vi.mock("@/lib/documents", () => ({
  hasOpenAmountMismatch: vi.fn(async () => false),
  isAmountLocked: vi.fn(async () => false),
  DOCUMENT_READ_KINDS: [],
}));
vi.mock("@/app/(app)/expenses/update-expense", () => ({
  expenseVersion: () => "v1",
}));
vi.mock("@/app/(app)/quotes/new/quote-form", () => ({ QuoteForm: () => null }));
vi.mock("@/app/(app)/credit-notes/new/credit-note-form", () => ({
  CreditNoteForm: () => null,
}));
vi.mock("@/app/(app)/expenses/new/expense-form", () => ({
  ExpenseForm: () => null,
}));
vi.mock("@/app/(app)/expenses/[id]/edit/expense-edit-form", () => ({
  ExpenseEditForm: () => null,
}));
vi.mock("@/app/(app)/contacts/new/contact-form", () => ({
  ContactForm: () => null,
}));
vi.mock("@/app/(app)/contacts/contact-list", () => ({
  ContactList: () => null,
}));

import NewQuotePage from "@/app/(app)/quotes/new/page";
import NewCreditNotePage from "@/app/(app)/credit-notes/new/page";
import NewExpensePage from "@/app/(app)/expenses/new/page";
import EditExpensePage from "@/app/(app)/expenses/[id]/edit/page";
import EditContactPage from "@/app/(app)/contacts/[id]/page";
import ContactsPage from "@/app/(app)/contacts/page";

// Every page that read the contact columns hands its form or list the tax ID
// of the identifier row: a German supplier in a Greek organisation shows DE.

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;
let expenseId: string;

/** The first value of the prop `name` in a rendered tree. */
function propOf(node: ReactNode, name: string): unknown {
  if (!node || typeof node !== "object") return undefined;
  const el = node as { props?: Record<string, unknown> };
  if (el.props && name in el.props) return el.props[name];
  const children = el.props?.children as ReactNode;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = propOf(child, name);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("pages hand their forms the tax ID of the identifier row", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [org] = await db
      .insert(organisations)
      .values({ name: "P", slug: "readers-pages", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const c = await insertContact(
      db,
      {
        orgId,
        displayName: "Berlin GmbH",
        type: "both",
        countryCode: "DE",
      },
      { vatNumber: "DE811111111", taxOffice: "Berlin Mitte" },
    );
    contactId = c.id;
    const [expense] = await db
      .insert(expenses)
      .values({
        orgId,
        expenseDate: "2026-03-10",
        currencyCode: "EUR",
        expenseNumber: "EXP-1",
        exchangeRate: "1",
        subtotal: "10.00",
        taxAmount: "0.00",
        total: "10.00",
        contactId,
      } as never)
      .returning();
    expenseId = expense.id;
    sessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      role: "owner",
      org: { id: orgId, countryCode: "GR", defaultCurrency: "EUR" },
    });
  });
  afterAll(async () => teardown());

  const listed = { id: contactId, vatNumber: "DE811111111" };

  it("the new quote page", async () => {
    expect(propOf(await NewQuotePage(), "contacts")).toMatchObject([
      { displayName: "Berlin GmbH", vatNumber: "DE811111111" },
    ]);
  });

  it("the new credit note page", async () => {
    const tree = await NewCreditNotePage({ searchParams: Promise.resolve({}) });
    expect(propOf(tree, "contacts")).toMatchObject([
      { displayName: "Berlin GmbH", vatNumber: "DE811111111" },
    ]);
  });

  it("the new expense page", async () => {
    const tree = await NewExpensePage({ searchParams: Promise.resolve({}) });
    expect(propOf(tree, "contacts")).toMatchObject([
      { displayName: "Berlin GmbH", vatNumber: "DE811111111" },
    ]);
  });

  it("the expense edit page", async () => {
    const tree = await EditExpensePage({
      params: Promise.resolve({ id: expenseId }),
    });
    expect(propOf(tree, "contacts")).toMatchObject([
      { displayName: "Berlin GmbH", vatNumber: "DE811111111" },
    ]);
  });

  it("the contact edit page", async () => {
    const tree = await EditContactPage({
      params: Promise.resolve({ id: contactId }),
    });
    expect(propOf(tree, "contact")).toMatchObject({
      vatNumber: "DE811111111",
      taxOffice: "Berlin Mitte",
    });
  });

  it("the contact list page", async () => {
    const tree = await ContactsPage({ searchParams: Promise.resolve({}) });
    expect(propOf(tree, "contacts")).toMatchObject([
      { id: contactId, vatNumber: listed.vatNumber },
    ]);
  });
});
