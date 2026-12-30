import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import type { ReactNode } from "react";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { insertContact } from "../helpers/contact-tax";
import { setSharedDb } from "../helpers/shared-db-mock";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: vi.fn(async () => ({})),
  todayFor: () => "2026-03-10",
}));
vi.mock("@/app/(app)/invoices/new/invoice-form", () => ({
  InvoiceForm: () => null,
}));

import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";
import { prepareDraftExpense } from "@/lib/expenses/draft-expenses";
import NewInvoicePage from "@/app/(app)/invoices/new/page";

// Every reader that used the old contact columns shows the tax ID of the
// identifier row, with the prefix of the contact's country.

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;

/** The first element in a rendered tree whose props include `contacts`. */
function findContacts(node: ReactNode): unknown[] | undefined {
  if (!node || typeof node !== "object") return undefined;
  const el = node as { props?: Record<string, unknown> };
  if (Array.isArray(el.props?.contacts)) return el.props.contacts as unknown[];
  const children = el.props?.children as ReactNode;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findContacts(child);
    if (found) return found;
  }
  return undefined;
}

describe("readers show the tax ID of the identifier row", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [org] = await db
      .insert(organisations)
      .values({ name: "R", slug: "readers", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const c = await insertContact(
      db,
      { orgId, displayName: "Berlin GmbH", type: "both", countryCode: "DE" },
      { vatNumber: "DE811111111" },
    );
    contactId = c.id;
    sessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      role: "owner",
      org: { id: orgId, countryCode: "GR", defaultCurrency: "EUR" },
    });
  });
  afterAll(async () => teardown());

  it("a draft invoice keeps the tax ID text of its contact", async () => {
    const inv = await createDraftInvoice(orgId, {
      contactId,
      issueDate: "2026-03-10",
      items: [
        {
          sortOrder: 0,
          name: "Work",
          quantity: "1",
          unitPrice: "100",
          taxRate: "0",
        },
      ],
    } as never);
    expect(inv.invoice.contactVatNumber).toBe("DE811111111");
  });

  it("a draft expense keeps the tax ID text of its contact", async () => {
    const prepared = await prepareDraftExpense(db, orgId, {
      contactId,
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: "",
      contactName: "",
      contactVatNumber: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: "Work",
          quantity: "1",
          unitPrice: "100",
          taxRate: "0",
        },
      ],
    } as never);
    expect(prepared.contactVatNumber).toBe("DE811111111");
  });

  it("the new invoice page hands the form contacts with their tax ID", async () => {
    const tree = await NewInvoicePage();
    expect(findContacts(tree)).toMatchObject([
      { id: contactId, vatNumber: "DE811111111" },
    ]);
  });
});
