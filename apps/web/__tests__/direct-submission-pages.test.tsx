// @vitest-environment jsdom
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions,
  creditNoteItems,
  creditNotes,
  invoiceItems,
  invoices,
  organisations,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import en from "../messages/en.json";

// The four pages that touch sending to the tax system, rendered with direct
// submission off (the default) and on. Off shows no sending control and no
// status, but keeps the MARK the tax system already gave. Nothing is sent: no
// button that sends is pressed, and no transport exists in this file.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (ns: string) => {
    const t = (key: string, values?: Record<string, unknown>) => {
      const found = ns
        .split(".")
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en);
      const text = (found as Record<string, string>)?.[key] ?? `${ns}.${key}`;
      return text.replace(/\{(\w+)\}/g, (_m, k) => String(values?.[k] ?? ""));
    };
    t.rich = t;
    return t;
  },
  getLocale: async () => "en",
}));
vi.mock("@/app/(app)/documents/user-number-format", () => ({
  getUserNumberFormat: async () => ({
    dateFormat: "DD/MM/YYYY",
    numberFormat: "eu",
    timeZone: "UTC",
  }),
}));
vi.mock("@/lib/capabilities", async (orig) => ({
  ...(await orig<object>()),
  contextForWeb: async () => ({ timeZone: "UTC" }),
  todayFor: () => "2026-03-15",
}));
// Async client components cannot render here; they show no send control.
vi.mock("@/app/(app)/settings/integrations/mydata/sync-status-card", () => ({
  SyncStatusCard: () => null,
}));
// Present once the credit note submission error is on the page (#954).
vi.mock("@/app/(app)/credit-notes/[id]/submission-error", () => ({
  SubmissionError: () => null,
}));
vi.mock("@/app/(app)/invoices/[id]/mydata-qr", () => ({
  MydataQr: () => null,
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
vi.mock("@/app/(app)/credit-notes/actions", () => ({
  publishCreditNote: vi.fn(),
  sendCreditNote: vi.fn(),
  cancelCreditNote: vi.fn(),
  deleteCreditNote: vi.fn(),
}));

const InvoicePage = (await import("@/app/(app)/invoices/[id]/page")).default;
const InvoiceListPage = (await import("@/app/(app)/invoices/page")).default;
const CreditNotePage = (await import("@/app/(app)/credit-notes/[id]/page"))
  .default;
const SettingsPage = (
  await import("@/app/(app)/settings/integrations/mydata/page")
).default;

const MARK = "400000000000042";
const confirmMock = vi.fn(() => false);
vi.stubGlobal("confirm", confirmMock);

let teardown: () => Promise<void>;
let orgId: string;
let seq = 0;
const db = () => dbHolder.current;

function session(org: string) {
  return {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role: "owner",
    org: {
      id: org,
      name: "Org",
      slug: "org",
      countryCode: "GR",
      defaultCurrency: "EUR",
      fiscalYearStart: 1,
      taxId: "123456789",
      taxAuthority: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      region: null,
      phone: null,
      setupCompletedSteps: [],
      isDemo: false,
    },
  };
}

async function seedInvoice(
  status: number,
  subStatus: number,
  submission: Partial<typeof countryIntegrationSubmissions.$inferInsert> = {},
) {
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  const [inv] = await db()
    .insert(invoices)
    .values({
      orgId,
      contactId: contact.id,
      status,
      invoiceNumber: `P-${++seq}`,
      issueDate: "2026-03-10",
      contactName: "Client",
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
      balance: "124.00",
    })
    .returning();
  await db().insert(invoiceItems).values({
    invoiceId: inv.id,
    name: "Work",
    quantity: "1",
    unitPrice: "100.00",
    taxRate: "24",
    taxAmount: "24.00",
    lineTotal: "124.00",
  });
  await db()
    .insert(countryIntegrationSubmissions)
    .values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      invoiceId: inv.id,
      status: subStatus,
      externalId: MARK,
      attemptCount: 1,
      ...submission,
    });
  return inv;
}

async function seedCreditNote(status: number) {
  const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
  const [cn] = await db()
    .insert(creditNotes)
    .values({
      orgId,
      contactId: inv.contactId,
      invoiceId: inv.id,
      status,
      creditNoteNumber: `PCN-${++seq}`,
      issueDate: "2026-03-11",
      contactName: "Client",
      reason: "correction",
      subtotal: "10.00",
      taxAmount: "2.40",
      total: "12.40",
    })
    .returning();
  await db().insert(creditNoteItems).values({
    creditNoteId: cn.id,
    name: "Refund",
    quantity: "1",
    unitPrice: "10.00",
    taxRate: "24",
    taxAmount: "2.40",
    lineTotal: "12.40",
  });
  await db().insert(countryIntegrationSubmissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    creditNoteId: cn.id,
    status: STATUS.CONFIRMED,
    externalId: MARK,
    attemptCount: 1,
  });
  return cn;
}

const view = (node: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>,
  );
const text = () => document.body.textContent ?? "";
const m = en.integrations.mydata;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  const [org] = await db()
    .insert(organisations)
    .values({ name: "T", slug: `pages-${++seq}`, countryCode: "GR" })
    .returning();
  orgId = org.id;
  await db()
    .insert(countryIntegrationCredentials)
    .values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: {
        aadeUserId: "test-user",
        subscriptionKey: "test-key",
        environment: "sandbox",
      },
      isActive: true,
    });
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
  confirmMock.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe.each([
  ["off", undefined],
  ["unknown value", "banana"],
])("direct submission %s", (_label, value) => {
  beforeEach(() => {
    if (value === undefined) delete process.env.EINVOICING_DIRECT_SUBMISSION;
    else vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", value);
  });

  it("invoice page: keeps the MARK, hides sending controls and status", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
    view(await InvoicePage({ params: Promise.resolve({ id: inv.id }) }));
    expect(text()).toContain(en.invoices.mydataReported);
    expect(text()).toContain(MARK);
    expect(screen.queryByText(en.invoices.mydataCancel)).toBeNull();
    expect(screen.queryByText(en.invoices.mydataRetry)).toBeNull();
    expect(screen.queryByAltText(en.invoices.mydataQrAlt)).toBeNull();
  });

  it("invoice page: cancel says the invoice stays valid at myDATA", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
    view(await InvoicePage({ params: Promise.resolve({ id: inv.id }) }));
    fireEvent.click(screen.getByText(en.invoices.cancel));
    expect(confirmMock).toHaveBeenCalledWith(
      en.invoices.cancelConfirmStaysAtMydata,
    );
  });

  it("invoice page: a failed row shows nothing about the tax system", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.FAILED);
    view(await InvoicePage({ params: Promise.resolve({ id: inv.id }) }));
    expect(screen.queryByText(en.invoices.mydataRetry)).toBeNull();
    expect(screen.queryByText(en.invoices.mydataFailed)).toBeNull();
    expect(text()).not.toContain(en.invoices.mydataReported);
    fireEvent.click(screen.getByText(en.invoices.cancel));
    expect(confirmMock).toHaveBeenCalledWith(en.invoices.cancelConfirm);
  });

  it("invoice page: a cancelled invoice with an unclear send keeps its warning", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.CANCELLED, STATUS.FAILED, {
      externalId: null,
      errorCode: "SEND_UNCLEAR",
    });
    view(await InvoicePage({ params: Promise.resolve({ id: inv.id }) }));
    expect(text()).toContain(en.invoices.cancelledMaybeSent);
  });

  it("invoice list: no myDATA status", async () => {
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
    view(await InvoiceListPage({ searchParams: Promise.resolve({}) }));
    expect(text()).not.toContain("myDATA");
  });

  it("credit note page: send says nothing about the tax authority, cancel says it stays valid", async () => {
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.PUBLISHED);
    view(await CreditNotePage({ params: Promise.resolve({ id: cn.id }) }));
    expect(text()).toContain(en.creditNotes.mydataReported);
    expect(text()).toContain(MARK);
    fireEvent.click(screen.getByText(en.creditNotes.send));
    expect(confirmMock).toHaveBeenLastCalledWith(en.creditNotes.sendConfirm);
    fireEvent.click(screen.getByText(en.creditNotes.cancel));
    expect(confirmMock).toHaveBeenLastCalledWith(
      en.creditNotes.cancelConfirmStaysAtMydata,
    );
  });

  it("settings page: says sending is off and promises no sending", async () => {
    view(await SettingsPage());
    expect(text()).toContain(m.sendingOff);
    expect(text()).not.toContain(m.aboutSendsOn);
    expect(text()).toContain(m.description);
  });
});

describe("direct submission on", () => {
  beforeEach(() => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
  });

  it("invoice page: shows status and controls, cancel goes to the tax authority", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
    view(await InvoicePage({ params: Promise.resolve({ id: inv.id }) }));
    expect(screen.getByText(en.invoices.mydataCancel)).toBeTruthy();
    expect(text()).not.toContain(en.invoices.mydataReported);
    fireEvent.click(screen.getByText(en.invoices.cancel));
    expect(confirmMock).toHaveBeenCalledWith(en.invoices.cancelConfirmTax);
  });

  it("invoice list: shows the myDATA status", async () => {
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED);
    view(await InvoiceListPage({ searchParams: Promise.resolve({}) }));
    expect(text()).toContain("myDATA");
  });

  it("credit note page: send says the document goes to the tax authority", async () => {
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.PUBLISHED);
    view(await CreditNotePage({ params: Promise.resolve({ id: cn.id }) }));
    expect(text()).toContain(en.creditNotes.mydataReported);
    expect(text()).toContain(MARK);
    fireEvent.click(screen.getByText(en.creditNotes.send));
    expect(confirmMock).toHaveBeenLastCalledWith(en.creditNotes.sendConfirmTax);
  });

  it("settings page: says documents are sent", async () => {
    view(await SettingsPage());
    expect(text()).not.toContain(m.sendingOff);
    expect(text()).toContain(m.aboutSendsOn);
  });
});
