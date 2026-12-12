// @vitest-environment jsdom
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  INVOICE_STATUS,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
import type { Invoice } from "@opentab/db/schema";
import en from "../messages/en.json";
import { loadInvoiceCredit, summariseCredit } from "../lib/invoicing";
import { creditRefusalMessage } from "../app/(app)/credit-notes/credit-refusal";
import { CreditNotesSection } from "../app/(app)/invoices/[id]/credit-notes-section";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/invoices/actions", () => ({
  publishInvoice: vi.fn(),
  sendInvoice: vi.fn(),
  markAsPaid: vi.fn(),
  cancelInvoice: vi.fn(),
  deleteInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/integration-actions", () => ({
  retryIntegrationSubmission: vi.fn(),
  cancelIntegrationSubmission: vi.fn(),
}));
const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");

// AC-6, AC-7, AC-8: the invoice screen's credit section and its figures.
describe("summariseCredit", () => {
  it("partial credit: net and open drop, no warning", () => {
    expect(summariseCredit("124.00", "40.00", "84.00")).toMatchObject({
      credited: "40.00",
      net: "84.00",
      open: "84.00",
      excess: "0.00",
      hasCredit: true,
      fullyCredited: false,
      overCredited: false,
    });
  });

  it("over-credited: open and net are 0, the excess is reported", () => {
    expect(summariseCredit("124.00", "620.00", "0.00")).toMatchObject({
      net: "0.00",
      open: "0.00",
      excess: "496.00",
      fullyCredited: true,
      overCredited: true,
    });
  });

  it("a few cents short of the total still counts as fully credited", () => {
    const c = summariseCredit("1250.00", "1249.99", "0.00");
    expect(c.fullyCredited).toBe(true);
    expect(c.overCredited).toBe(false);
  });

  it("no credit: nothing is credited in full", () => {
    expect(summariseCredit("100.00", "0.00", "100.00")).toMatchObject({
      hasCredit: false,
      fullyCredited: false,
    });
  });
});

describe("loadInvoiceCredit", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let contactId: string;
  let n = 0;

  async function seedInvoice(values: Partial<typeof invoices.$inferInsert>) {
    const [row] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId,
        contactName: "Client",
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-11-01",
        status: INVOICE_STATUS.SENT,
        total: "124.00",
        balance: "124.00",
        ...values,
      })
      .returning();
    return row;
  }

  async function seedCredit(
    invoiceId: string,
    total: string,
    values: Partial<typeof creditNotes.$inferInsert> = {},
  ) {
    await db.insert(creditNotes).values({
      orgId,
      contactId,
      invoiceId,
      contactName: "Client",
      creditNoteNumber: `CN-${++n}`,
      issueDate: "2026-11-20",
      status: CREDIT_NOTE_STATUS.PUBLISHED,
      subtotal: total,
      taxAmount: "0.00",
      total,
      reason: CREDIT_NOTE_REASON.RETURN,
      ...values,
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org", slug: `inv-credit-${++n}`, countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [other] = await db
      .insert(organisations)
      .values({ name: "Other", slug: `inv-credit-o-${n}`, countryCode: "GR" })
      .returning();
    otherOrgId = other.id;
    [{ id: contactId }] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
  });

  it("lists every credit note, counts only published and sent ones", async () => {
    const inv = await seedInvoice({});
    await seedCredit(inv.id, "40.00");
    await seedCredit(inv.id, "10.00", { status: CREDIT_NOTE_STATUS.DRAFT });
    await seedCredit(inv.id, "20.00", { status: CREDIT_NOTE_STATUS.CANCELLED });
    const data = await loadInvoiceCredit(db, orgId, inv.id);
    expect(data?.notes).toHaveLength(3);
    expect(data?.credit).toMatchObject({
      total: "124.00",
      credited: "40.00",
      open: "84.00",
      net: "84.00",
    });
  });

  it("over-credited invoice: open 0, excess shown, no row changed", async () => {
    const inv = await seedInvoice({});
    await seedCredit(inv.id, "620.00");
    const data = await loadInvoiceCredit(db, orgId, inv.id);
    expect(data?.credit).toMatchObject({
      credited: "620.00",
      open: "0.00",
      excess: "496.00",
      overCredited: true,
    });
    const [after] = await db.select().from(invoices);
    expect(after.balance).toBe("124.00");
    expect(after.total).toBe("124.00");
  });

  it("paid invoice with credit keeps balance 0 and shows the net", async () => {
    const inv = await seedInvoice({
      status: INVOICE_STATUS.PAID,
      balance: "0.00",
    });
    await seedCredit(inv.id, "24.00");
    const data = await loadInvoiceCredit(db, orgId, inv.id);
    expect(data?.credit).toMatchObject({
      credited: "24.00",
      open: "0.00",
      net: "100.00",
    });
  });

  it("gives null for another organisation's invoice", async () => {
    const inv = await seedInvoice({});
    await seedCredit(inv.id, "40.00");
    expect(await loadInvoiceCredit(db, otherOrgId, inv.id)).toBeNull();
  });
});

function intl(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>
  );
}

/** The amount shown next to a label in the figures list. */
const figure = (label: string) =>
  screen.getByText(label).nextElementSibling?.textContent ?? "";

describe("CreditNotesSection", () => {
  const notes = [
    {
      id: "c1",
      creditNoteNumber: "CN-0001",
      issueDate: "2026-11-20",
      status: CREDIT_NOTE_STATUS.SENT,
      total: "620.00",
      currencyCode: "EUR",
    },
  ];

  it("lists number, date, status and amount with the four figures", () => {
    render(
      intl(
        <CreditNotesSection
          notes={notes}
          credit={summariseCredit("124.00", "40.00", "84.00")}
          currencyCode="EUR"
          numberFormat="eu"
        />,
      ),
    );
    expect(screen.getByText("CN-0001")).toBeTruthy();
    expect(screen.getByText("2026-11-20")).toBeTruthy();
    expect(screen.getByText(en.creditNotes.statusSent)).toBeTruthy();
    expect(figure(en.invoices.creditCredited)).toMatch(/^€40,00$/);
    expect(figure(en.invoices.creditNet)).toMatch(/^€84,00$/);
    expect(figure(en.invoices.creditOpenBalance)).toMatch(/^€84,00$/);
    expect(screen.getByText("€620,00")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
  });

  it("warns when over-credited and shows an open balance of 0", () => {
    render(
      intl(
        <CreditNotesSection
          notes={notes}
          credit={summariseCredit("124.00", "620.00", "0.00")}
          currencyCode="EUR"
          numberFormat="eu"
        />,
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain("496,00");
    expect(figure(en.invoices.creditOpenBalance)).toMatch(/^€0,00$/);
    expect(figure(en.invoices.creditNet)).toMatch(/^€0,00$/);
    cleanup();
  });

  it("renders nothing without credit notes", () => {
    const { container } = render(
      intl(
        <CreditNotesSection
          notes={[]}
          credit={summariseCredit("124.00", "0.00", "124.00")}
          currencyCode="EUR"
          numberFormat="eu"
        />,
      ),
    );
    expect(container.textContent).toBe("");
    cleanup();
  });
});

describe("Issue Credit Note button", () => {
  const invoice = { id: "i1", status: INVOICE_STATUS.SENT } as Invoice;
  const hasButton = () =>
    screen
      .queryAllByRole("button")
      .some((b) => b.textContent === en.invoices.issueCreditNote);

  it("shows while something is left to credit, hides when fully credited", () => {
    render(intl(<InvoiceActions invoice={invoice} />));
    expect(hasButton()).toBe(true);
    cleanup();
    render(intl(<InvoiceActions invoice={invoice} fullyCredited />));
    expect(hasButton()).toBe(false);
    cleanup();
  });
});

describe("creditRefusalMessage with nothing left", () => {
  const t = (key: string, v: { amount: string }) =>
    (en.creditNotes.creditErrors as Record<string, string>)[
      key.split(".")[1]
    ].replace("{amount}", v.amount);

  it("says fully credited, not 'up to 0,00'", () => {
    const msg = creditRefusalMessage(
      t,
      { _: ["CREDIT_EXCEEDS_INVOICE"], remaining: ["0.00"] },
      "EUR",
      "eu",
    );
    expect(msg).toBe(en.creditNotes.creditErrors.CREDIT_FULLY_CREDITED);
    expect(msg).not.toContain("still credit");
  });

  it("keeps the amount when room is left", () => {
    const msg = creditRefusalMessage(
      t,
      "CREDIT_EXCEEDS_INVOICE",
      "EUR",
      "eu",
      "24.00",
    );
    expect(msg).toContain("24,00");
  });
});
