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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions,
  creditNoteItems,
  creditNotes,
  documents,
  invoiceItems,
  invoices,
  organisations,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// With direct submission off (the default) nothing is sent to the tax system:
// not by a send, a retry or a cancel, and not by the one job that can send. The real
// myDATA integration runs against a stand-in transport that fails the test
// when a send or cancel request reaches it. No request leaves the process.

const { dbHolder, getSessionMock, transport } = vi.hoisted(() => {
  const state = {
    sent: [] as string[],
    /** When set, a send or cancel request is recorded and answered, not refused. */
    allow: false,
    /** What a cancel request is answered with while `allow` is set; null: no answer. */
    cancelReply: null as null | { status: number; body: string },
  };
  const noopLog = {
    info: () => {},
    warn: () => {},
    error: () => {},
    time: () => () => {},
  };
  return {
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    transport: {
      state,
      value: {
        baseUrl: () => "https://tax-stand-in.invalid",
        host: {
          log: () => noopLog,
          fetch: async (url: string) => {
            const isSend =
              /SendInvoicesDoc|SendPaymentsMethod|CancelInvoice/.test(url);
            if (isSend) {
              state.sent.push(url);
              if (!state.allow) {
                throw new Error(`a request reached the tax system: ${url}`);
              }
              if (state.cancelReply && url.includes("CancelInvoice")) {
                return {
                  status: state.cancelReply.status,
                  body: Buffer.from(state.cancelReply.body),
                };
              }
            }
            // Reads fail as an unreachable host; a stand-in never answers.
            throw new Error("stand-in transport has no answer");
          },
        },
      },
    },
  };
});

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({
  recordActivityInTx: vi.fn().mockResolvedValue(undefined),
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: vi.fn(async () => Buffer.from("pdf")),
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/transport", () => ({
  mydataTransport: transport.value,
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));

const invoiceActions = await import("@/app/(app)/invoices/actions");
const integrationActions =
  await import("@/app/(app)/invoices/integration-actions");
const creditNoteActions = await import("@/app/(app)/credit-notes/actions");
const { submitInvoiceThroughPlugins, cancelInvoiceOnPlugins } =
  await import("@/lib/country/submit-invoice");
const { submitCreditNoteThroughPlugins } =
  await import("@/lib/country/submit-credit-note");
const { createDocument } = await import("@/lib/books");
const { processSendDocument } =
  await import("@/lib/jobs/processors/send-document");
const { inOrg } = await import("@/lib/tenancy");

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

const orgCtx = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });

async function seedInvoice(
  status: number,
  submissionStatus?: number,
  externalId: string | null = null,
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
      invoiceNumber: status === INVOICE_STATUS.DRAFT ? null : `A-${++seq}`,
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
  if (submissionStatus !== undefined) {
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: inv.id,
        status: submissionStatus,
        externalId,
        attemptCount: 1,
        nextRetryAt: new Date(Date.now() - 60_000),
      });
  }
  return inv;
}

async function seedCreditNote(status: number) {
  const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED, "4000");
  const [cn] = await db()
    .insert(creditNotes)
    .values({
      orgId,
      contactId: inv.contactId,
      invoiceId: inv.id,
      status,
      creditNoteNumber:
        status === CREDIT_NOTE_STATUS.DRAFT ? null : `CN-${++seq}`,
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
  return cn;
}

const submissionRows = () =>
  db()
    .select()
    .from(countryIntegrationSubmissions)
    .where(eq(countryIntegrationSubmissions.orgId, orgId));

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
    .values({ name: "T", slug: `silent-${++seq}`, countryCode: "GR" })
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
  transport.state.sent.length = 0;
  transport.state.allow = false;
  transport.state.cancelReply = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ["unset", undefined],
  ["empty", ""],
  ["an unknown word", "banana"],
  ["off", "off"],
])("direct submission %s", (_label, value) => {
  beforeEach(() => {
    if (value === undefined) delete process.env.EINVOICING_DIRECT_SUBMISSION;
    else vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", value);
  });

  afterEach(() => {
    expect(transport.state.sent).toEqual([]);
  });

  it("sendInvoice still sends: status, number, no tax request", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.DRAFT);
    expect(await invoiceActions.sendInvoice(inv.id)).toEqual({ success: true });
    const [after] = await db()
      .select()
      .from(invoices)
      .where(eq(invoices.id, inv.id));
    expect(after.status).toBe(INVOICE_STATUS.SENT);
    expect(after.invoiceNumber).not.toBeNull();
    expect(await submissionRows()).toHaveLength(0);
  });

  it("sendCreditNote still sends, with no tax request", async () => {
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.PUBLISHED);
    expect(await creditNoteActions.sendCreditNote(cn.id)).toEqual({
      success: true,
    });
    const [after] = await db()
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.id, cn.id));
    expect(after.status).toBe(CREDIT_NOTE_STATUS.SENT);
  });

  it.each([
    ["pending", STATUS.PENDING],
    ["submitted, answer unclear", STATUS.SUBMITTED],
    ["failed", STATUS.FAILED],
    ["retry scheduled", STATUS.RETRY_SCHEDULED],
    ["failed for good", STATUS.FAILED_PERMANENT],
  ])("retry of a %s invoice sends nothing", async (_n, status) => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, status);
    const before = await submissionRows();

    const viaAction = await integrationActions.retryIntegrationSubmission(
      inv.id,
    );
    expect(viaAction).toMatchObject({
      success: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
    const viaService = await submitInvoiceThroughPlugins(inv.id, orgCtx());
    expect(viaService[0]).toMatchObject({
      ok: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
    // The row is left as it was: no attempt opened, nothing rewritten.
    expect(await submissionRows()).toEqual(before);
  });

  it("cancel of a confirmed invoice sends no cancellation", async () => {
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400001",
    );
    expect(
      await integrationActions.cancelIntegrationSubmission(inv.id),
    ).toMatchObject({
      success: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
    const viaService = await cancelInvoiceOnPlugins(inv.id, orgCtx());
    expect(viaService[0]).toMatchObject({ ok: false });
  });

  it("cancelling a sent invoice sends no cancellation", async () => {
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400002",
    );
    expect(await invoiceActions.cancelInvoice(inv.id)).toEqual({
      success: true,
      remoteCopies: [
        { kind: "mydata", cancelled: false, reason: "switched_off" },
      ],
    });
    const [after] = await db()
      .select()
      .from(invoices)
      .where(eq(invoices.id, inv.id));
    expect(after.status).toBe(INVOICE_STATUS.CANCELLED);
  });

  it("a credit note waiting for the tax system sends nothing", async () => {
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.SENT);
    await db().insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      creditNoteId: cn.id,
      status: STATUS.RETRY_SCHEDULED,
      attemptCount: 1,
    });
    const results = await submitCreditNoteThroughPlugins(cn.id, orgCtx());
    expect(results[0]).toMatchObject({
      ok: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
  });

  it("the myDATA sync job sends nothing while documents wait", async () => {
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.PENDING);
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.FAILED);
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.RETRY_SCHEDULED);
    const before = await submissionRows();
    const { runMydataIntegrationSync } =
      await import("@/lib/country/providers/gr/integrations/mydata/inbound/job");
    await runMydataIntegrationSync(orgId, "manual").catch(() => {});
    expect(transport.state.sent).toEqual([]);
    expect(await submissionRows()).toEqual(before);
  });
});

describe("cancelling says what happened to the confirmed copy at the tax system", () => {
  const CANCEL_OK = `<ResponseDoc><response><index>1</index>
    <invoiceMark>400000000000009</invoiceMark>
    <cancellationMark>400000000000010</cancellationMark>
    <statusCode>Success</statusCode></response></ResponseDoc>`;

  const confirmed = (id: string) =>
    submissionRows().then((rows) => rows.find((r) => r.invoiceId === id));

  beforeEach(() => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    transport.state.allow = true;
  });

  it("switch on, credentials removed: not cancelled there, nothing sent", async () => {
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400003",
    );
    await db()
      .delete(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgId));
    expect(await invoiceActions.cancelInvoice(inv.id)).toEqual({
      success: true,
      remoteCopies: [
        { kind: "mydata", cancelled: false, reason: "no_credentials" },
      ],
    });
    expect(transport.state.sent).toEqual([]);
    expect((await confirmed(inv.id))?.status).toBe(STATUS.CONFIRMED);
  });

  it("switch on, credentials switched off: not cancelled there", async () => {
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400004",
    );
    await db()
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.orgId, orgId));
    expect(await invoiceActions.cancelInvoice(inv.id)).toMatchObject({
      remoteCopies: [{ cancelled: false, reason: "no_credentials" }],
    });
  });

  it("switch on, the tax system cancels it: cancelled there", async () => {
    transport.state.cancelReply = { status: 200, body: CANCEL_OK };
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400005",
    );
    expect(await invoiceActions.cancelInvoice(inv.id)).toEqual({
      success: true,
      remoteCopies: [{ kind: "mydata", cancelled: true }],
    });
    expect((await confirmed(inv.id))?.status).toBe(STATUS.CANCELLED);
  });

  it.each([
    ["an error answer", { status: 500, body: "boom" }],
    ["no answer at all", null],
  ])(
    "switch on, the tax system gives %s: not cancelled there",
    async (_n, reply) => {
      transport.state.cancelReply = reply;
      const inv = await seedInvoice(
        INVOICE_STATUS.SENT,
        STATUS.CONFIRMED,
        "400006",
      );
      expect(await invoiceActions.cancelInvoice(inv.id)).toEqual({
        success: true,
        remoteCopies: [{ kind: "mydata", cancelled: false, reason: "failed" }],
      });
      expect((await confirmed(inv.id))?.status).toBe(STATUS.CONFIRMED);
    },
  );

  it("an invoice the tax system never confirmed has no remote copy to report", async () => {
    const inv = await seedInvoice(INVOICE_STATUS.SENT, STATUS.FAILED);
    expect(await invoiceActions.cancelInvoice(inv.id)).toEqual({
      success: true,
    });
    expect(transport.state.sent).toEqual([]);
  });

  it("a copy of another invoice is not reported", async () => {
    await seedInvoice(INVOICE_STATUS.SENT, STATUS.CONFIRMED, "400007");
    const other = await seedInvoice(INVOICE_STATUS.SENT);
    expect(await invoiceActions.cancelInvoice(other.id)).toEqual({
      success: true,
    });
  });

  it("the manual cancel at the tax system fails when credentials are gone", async () => {
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "400008",
    );
    await db()
      .delete(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgId));
    expect(
      await integrationActions.cancelIntegrationSubmission(inv.id),
    ).toMatchObject({ success: false, errorCode: "NO_CREDENTIALS" });
    expect((await confirmed(inv.id))?.status).toBe(STATUS.CONFIRMED);
  });

  it.each([
    ["switch on", "on"],
    ["switch off", "off"],
  ])(
    "a credit note with a confirmed copy says it stays valid there (%s)",
    async (_n, value) => {
      vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", value);
      const cn = await seedCreditNote(CREDIT_NOTE_STATUS.SENT);
      await db().insert(countryIntegrationSubmissions).values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        creditNoteId: cn.id,
        status: STATUS.CONFIRMED,
        externalId: "400100",
        attemptCount: 1,
      });
      expect(await creditNoteActions.cancelCreditNote(cn.id)).toEqual({
        success: true,
        remoteCopies: [
          { kind: "mydata", cancelled: false, reason: "credit_note" },
        ],
      });
      expect(transport.state.sent).toEqual([]);
    },
  );

  it("a credit note without a confirmed copy has nothing to report", async () => {
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.SENT);
    expect(await creditNoteActions.cancelCreditNote(cn.id)).toEqual({
      success: true,
    });
  });
});

describe("the stand-in is reached when direct submission is on", () => {
  it("a send request arrives at the transport", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    transport.state.allow = true;
    const inv = await seedInvoice(INVOICE_STATUS.SENT);
    await submitInvoiceThroughPlugins(inv.id, orgCtx());
    expect(transport.state.sent.length).toBeGreaterThan(0);
  });

  it("a cancellation arrives at the transport", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    transport.state.allow = true;
    const inv = await seedInvoice(
      INVOICE_STATUS.SENT,
      STATUS.CONFIRMED,
      "4001",
    );
    await cancelInvoiceOnPlugins(inv.id, orgCtx());
    expect(transport.state.sent.some((u) => u.includes("CancelInvoice"))).toBe(
      true,
    );
  });

  it("a credit note arrives at the transport", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    transport.state.allow = true;
    const cn = await seedCreditNote(CREDIT_NOTE_STATUS.SENT);
    await submitCreditNoteThroughPlugins(cn.id, orgCtx());
    expect(transport.state.sent.length).toBeGreaterThan(0);
  });
});

describe("the send-document job obeys the switch", () => {
  const issued = async (status: "issued" | "void") => {
    await db()
      .update(organisations)
      .set({ taxId: "123456789" })
      .where(eq(organisations.id, orgId));
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const { id } = await createDocument(db() as never, {
      orgId,
      kind: "invoice",
      origin: "manual",
      contactId: contact.id,
      counterpartyTaxId: "987654321",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      content: {
        mode: "computed",
        lines: [
          {
            name: "Work",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
    });
    const number = `D-${++seq}`;
    await db()
      .update(documents)
      .set({ status, number, counterpartyName: "Client" })
      .where(eq(documents.id, id));
    if (status === "void") {
      await db().insert(countryIntegrationSubmissions).values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        documentId: id,
        status: STATUS.CONFIRMED,
        externalId: "4001",
        attemptCount: 1,
      });
    }
    return id;
  };
  const job = (documentId: string, task: "send" | "cancel") =>
    processSendDocument(
      { orgId, documentId, userId: null, task },
      {
        inOrg: (fn, o) =>
          inOrg({ orgId, userId: null }, fn, { ...o, base: db() as never }),
      },
    );
  const CASES = [
    ["send", "issued"],
    ["cancel", "void"],
  ] as const;

  it.each(CASES)("off: a %s job reaches no transport", async (task, status) => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "");
    expect(await job(await issued(status), task)).toMatchObject([
      { ok: false, errorCode: "DIRECT_SUBMISSION_DISABLED" },
    ]);
    expect(transport.state.sent).toEqual([]);
  });

  it.each(CASES)(
    "control, on: the same %s job arrives at the transport",
    async (task, status) => {
      vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
      transport.state.allow = true;
      // The stand-in answers no cancel, so that job throws to be tried again.
      await job(await issued(status), task).catch(() => undefined);
      expect(transport.state.sent.length).toBeGreaterThan(0);
    },
  );
});

describe("only the send-document job can send", () => {
  const root = join(__dirname, "..");
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory()
        ? files(full)
        : full.endsWith(".ts")
          ? [full]
          : [];
    });
  }
  const jobFiles = [
    ...files(join(root, "lib/jobs")),
    ...files(
      join(root, "lib/country/providers/gr/integrations/mydata/inbound"),
    ),
  ];

  it("finds the job files", () => {
    expect(jobFiles.length).toBeGreaterThan(10);
  });

  it("no other job file reaches a send, retry or cancel path", () => {
    const send =
      /submit-invoice|submit-credit-note|submit-document|cancel-document|submitDocument|cancelDocument|processSendDocument|submitInvoiceThroughPlugins|submitCreditNoteThroughPlugins|cancelInvoiceOnPlugins|sendInvoices|cancelInvoice|integration-actions/;
    const offenders = jobFiles.filter((f) =>
      send.test(readFileSync(f, "utf8")),
    );
    // It obeys the switch (above); a new name here needs the same proof.
    expect(offenders).toEqual([
      join(root, "lib/jobs/processors/send-document.ts"),
    ]);
  });
});
