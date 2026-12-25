import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
} from "@opentab/db/schema";
import { assertOutsideTenantScope, inOrg } from "@/lib/tenancy";
import {
  createDocument,
  createDocumentLink,
  type NewDocument,
} from "@/lib/books";
import { asApp, createOrg } from "./books/writer-fixtures";

// The integration is a stub: nothing here calls a tax authority, and a real
// host fails the test.

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/db", () => ({
  get db(): never {
    throw new Error("the shared db must not be used by submitDocument");
  },
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
vi.stubGlobal(
  "fetch",
  vi.fn(() => {
    throw new Error("a real host was called");
  }),
);

import { submitDocument } from "../lib/country/submit-document";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
let contactA: string;
const sent: unknown[] = [];
const submit = vi.fn();
const submitCreditNote = vi.fn();
const findSent = vi.fn();

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  [{ id: contactA }] = await db
    .insert(contacts)
    .values({ orgId: orgA, displayName: "Live Name", city: "Patras" })
    .returning({ id: contacts.id });
  getProviderMock.mockReturnValue({
    code: "GR",
    integrations: [
      {
        kind: "stub",
        label: "Stub",
        requiresCredentials: false,
        submit,
        submitCreditNote,
        findSent,
      },
    ],
  });
});
afterAll(() => teardown());

beforeEach(() => {
  sent.length = 0;
  submit.mockReset().mockImplementation(async (input) => {
    assertOutsideTenantScope("submit");
    sent.push(input);
    return { ok: true, externalId: "MARK-1" };
  });
  submitCreditNote.mockReset().mockImplementation(async (input) => {
    assertOutsideTenantScope("submitCreditNote");
    sent.push(input);
    return { ok: true, externalId: "MARK-2" };
  });
  findSent.mockReset().mockResolvedValue({ state: "not_found" });
});

const send = (orgId: string, documentId: string) =>
  submitDocument(
    { orgId, documentId, userId: null },
    { inOrg: (id, fn, o) => inOrg(id, fn, { ...o, base: db }) },
  );

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const line = (unitCode?: string) => ({
  name: "Work",
  quantity: "1",
  unitPrice: "10.02",
  unitCode,
  taxes: [vat24],
});

async function issue(over: Partial<NewDocument> = {}) {
  const input: NewDocument = {
    orgId: orgA,
    kind: "invoice",
    origin: "import",
    status: "issued",
    contactId: contactA,
    counterpartyName: "Frozen Ltd",
    counterpartyTaxId: "123456789",
    counterpartyCountry: "GR",
    counterpartyDetails: { postalCode: "11111", city: "Athens" },
    issueDate: "2026-02-10",
    currencyCode: "EUR",
    exchangeRate: "1",
    content: { mode: "computed", lines: [line(), line(), line()] },
    ...over,
  };
  return (await asApp(db, input.orgId, (tx) => createDocument(tx, input))).id;
}

const attempts = (id: string) =>
  db.select().from(submissions).where(eq(submissions.documentId, id));

describe("submitDocument", () => {
  it("T-24: three lines of 10.02 at 24% are sent with the stored figures, one attempt on document_id", async () => {
    const id = await issue();
    // The contact moves after issue: the frozen values go out (T-29).
    await db.update(contacts).set({ displayName: "Renamed", city: "Rhodes" });
    const results = await send(orgA, id);
    expect(results).toMatchObject([{ ok: true, externalId: "MARK-1" }]);
    const input = sent[0] as {
      invoice: Record<string, string>;
      items: { lineTotal: string; taxAmount: string; taxRate: string }[];
    };
    expect(input.items.map((i) => i.lineTotal)).toEqual([
      "12.43",
      "12.42",
      "12.42",
    ]);
    expect(input.items.map((i) => i.taxAmount)).toEqual([
      "2.41",
      "2.40",
      "2.40",
    ]);
    expect(input.items.map((i) => i.taxRate)).toEqual([
      "24.00",
      "24.00",
      "24.00",
    ]);
    expect(input.invoice).toMatchObject({
      subtotal: "30.06",
      taxAmount: "7.21",
      total: "37.27",
      contactName: "Frozen Ltd",
      contactVatNumber: "123456789",
      contactCity: "Athens",
      contactPostalCode: "11111",
    });
    const rows = await attempts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      invoiceId: null,
      creditNoteId: null,
      orgId: orgA,
    });
  });

  it("T-27: a confirmed document is not sent again; a draft and a void one are not sent", async () => {
    const id = await issue();
    await send(orgA, id);
    const again = await send(orgA, id);
    expect(again).toMatchObject([
      { ok: false, errorCode: "SEND_ALREADY_CONFIRMED" },
    ]);
    const draft = await issue({
      status: "draft",
      content: { mode: "computed", lines: [line()] },
    });
    const voided = await issue();
    await db
      .update(documents)
      .set({ status: "void" })
      .where(eq(documents.id, voided));
    for (const other of [draft, voided]) {
      expect(await send(orgA, other)).toMatchObject([
        { errorCode: "DOCUMENT_NOT_SENDABLE" },
      ]);
    }
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("T-27: switched off, nothing is called and nothing is stored", async () => {
    const id = await issue();
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    try {
      expect(await send(orgA, id)).toMatchObject([
        { ok: false, errorCode: "DIRECT_SUBMISSION_DISABLED" },
      ]);
    } finally {
      vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    }
    expect(submit).not.toHaveBeenCalled();
    expect(await attempts(id)).toHaveLength(0);
  });

  it("T-26: after a timeout the lookup is asked; found confirms without a call, not found sends once, unknown sends nothing", async () => {
    const mark = async (id: string) =>
      db.insert(submissions).values({
        orgId: orgA,
        countryCode: "GR",
        kind: "stub",
        documentId: id,
        status: STATUS.FAILED,
        errorCode: "SEND_UNCLEAR",
        attemptCount: 1,
      });
    const a = await issue();
    await mark(a);
    findSent.mockResolvedValue({ state: "found", externalId: "MARK-9" });
    expect(await send(orgA, a)).toMatchObject([
      { ok: true, externalId: "MARK-9" },
    ]);
    expect(submit).not.toHaveBeenCalled();

    const b = await issue();
    await mark(b);
    findSent.mockResolvedValue({ state: "not_found" });
    expect(await send(orgA, b)).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(await attempts(b)).toHaveLength(1);

    const c = await issue();
    await mark(c);
    findSent.mockResolvedValue({ state: "unknown" });
    expect(await send(orgA, c)).toMatchObject([
      { ok: false, errorCode: "SEND_CHECK_FAILED" },
    ]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("T-28: withholding, stamp duty, a debit note and a credit over two invoices are refused before any call", async () => {
    const withheld = await issue({
      content: {
        mode: "computed",
        lines: [
          {
            ...line(),
            unitPrice: "100.00",
            taxes: [
              vat24,
              { taxType: "withholding", categoryCode: null, rate: "20" },
            ],
          },
        ],
      },
    });
    const stamp = await issue({
      content: {
        mode: "computed",
        lines: [
          {
            ...line(),
            unitPrice: "100.00",
            taxes: [vat24],
          },
        ],
        documentTaxes: [
          {
            taxType: "stamp_duty" as const,
            categoryCode: null,
            amount: "3.60",
          },
        ],
      },
    });
    const debit = await issue({ kind: "debit_note" });
    const credit = await issue({ kind: "credit_note", reason: "return" });
    const p1 = await issue();
    const p2 = await issue();
    for (const parent of [p1, p2]) {
      await asApp(db, orgA, (tx) =>
        createDocumentLink(tx, {
          orgId: orgA,
          fromDocumentId: credit,
          toDocumentId: parent,
          type: "credits",
          amount: "10.00",
        }),
      );
    }
    const cases: [string, string][] = [
      [withheld, "TAXES_NOT_SUPPORTED"],
      [stamp, "TAXES_NOT_SUPPORTED"],
      [debit, "DOCUMENT_KIND_NOT_SUPPORTED"],
      [credit, "SEVERAL_PARENTS_NOT_SUPPORTED"],
    ];
    for (const [id, code] of cases) {
      expect(await send(orgA, id)).toMatchObject([
        { ok: false, errorCode: code },
      ]);
      const rows = await attempts(id);
      expect(rows).toMatchObject([
        { status: STATUS.FAILED, attemptCount: 0, errorCode: code },
      ]);
    }
    expect(submit).not.toHaveBeenCalled();
    expect(submitCreditNote).not.toHaveBeenCalled();
  });

  it("a credit note carries the credited invoice's confirmed id", async () => {
    const parent = await issue();
    await send(orgA, parent);
    const credit = await issue({ kind: "credit_note", reason: "return" });
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: credit,
        toDocumentId: parent,
        type: "credits",
        amount: "10.00",
      }),
    );
    expect(await send(orgA, credit)).toMatchObject([{ ok: true }]);
    expect(sent.at(-1)).toMatchObject({
      parentInvoice: { id: parent, externalId: "MARK-1" },
      creditNote: { reason: "return" },
    });
    // No lookup finds a credit note: an unclear send is never repeated.
    const other = await issue({ kind: "credit_note", reason: "return" });
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "stub",
      documentId: other,
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    expect(await send(orgA, other)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(submitCreditNote).toHaveBeenCalledTimes(1);
  });

  it("T-32: another organisation's document is not found, nothing is called or written", async () => {
    const id = await issue();
    const results = await send(orgB, id);
    expect(results).toMatchObject([{ ok: false, error: "Not found" }]);
    expect(submit).not.toHaveBeenCalled();
    expect(await attempts(id)).toHaveLength(0);
    // The rows of A stay invisible to B's scope.
    const seen = await inOrg(
      { orgId: orgB },
      (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(documents)
          .where(and(eq(documents.id, id))),
      { base: db },
    );
    expect(seen[0].n).toBe(0);
  });
});

describe("cancelDocument", () => {
  const cancel = vi.fn();

  const cancelAs = async (orgId: string, documentId: string) => {
    const { cancelDocument } = await import("../lib/country/cancel-invoice");
    return inOrg(
      { orgId },
      (tx) =>
        cancelDocument(tx, documentId, {
          id: orgId,
          taxId: "1",
          countryCode: "GR",
        }),
      { base: db },
    );
  };

  it("only an invoice of the organisation reaches the integration", async () => {
    cancel.mockReset().mockResolvedValue({ ok: true });
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        { kind: "stub", label: "Stub", requiresCredentials: false, cancel },
      ],
    });
    const confirm = (id: string) =>
      db.insert(submissions).values({
        orgId: orgA,
        countryCode: "GR",
        kind: "stub",
        documentId: id,
        status: STATUS.CONFIRMED,
        externalId: "MARK-5",
        attemptCount: 1,
      });
    const credit = await issue({ kind: "credit_note", reason: "return" });
    const elsewhere = await issue();
    await db
      .update(documents)
      .set({ issuer: "external", seriesId: null })
      .where(eq(documents.id, elsewhere));
    const mine = await issue();
    await db.insert(countryIntegrationCredentials).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "stub",
      configJson: {},
      isActive: true,
    });
    await confirm(credit);
    await confirm(mine);
    expect(await cancelAs(orgA, credit)).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_KIND_NOT_SUPPORTED" },
    ]);
    expect(await cancelAs(orgA, elsewhere)).toMatchObject([{ ok: false }]);
    expect(await cancelAs(orgB, mine)).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_FOUND" },
    ]);
    expect(await cancelAs(orgA, randomUUID())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_FOUND" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect(await cancelAs(orgA, mine)).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
