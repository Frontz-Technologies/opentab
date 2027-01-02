/**
 * Behaviour of `submitDocument` that a one-line change could break unnoticed:
 * each test below was shown to fail when its line was changed. The integration
 * is a stub: nothing here contacts a tax authority, and a real host fails the
 * test.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  activities,
  contacts,
  countryIntegrationCredentials,
  documents,
  organisations,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
} from "@opentab/db/schema";
import { assertOutsideTenantScope, inOrg } from "@/lib/tenancy";
import {
  createDocument,
  createDocumentLink,
  type NewDocument,
} from "@/lib/books";
import { asApp, createOrg } from "./books/writer-fixtures";

const { getProviderMock, activity } = vi.hoisted(() => ({
  getProviderMock: vi.fn(),
  activity: { failNext: false },
}));
vi.mock("@/lib/country/provider", () => ({
  getCountryProvider: getProviderMock,
}));
vi.mock("@/lib/db", () => ({
  get db(): never {
    throw new Error("the shared db must not be used by submitDocument");
  },
}));
vi.mock("@/lib/activities/record", async (orig) => {
  const actual = await orig<typeof import("@/lib/activities/record")>();
  return {
    ...actual,
    recordActivityInTx: (
      ...args: Parameters<typeof actual.recordActivityInTx>
    ) => {
      if (activity.failNext) {
        activity.failNext = false;
        throw new Error("activity write failed");
      }
      return actual.recordActivityInTx(...args);
    },
  };
});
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
const submit = vi.fn();
const submitCreditNote = vi.fn();
const validate = vi.fn();
const SENT = { sentIssuer: { taxId: "123456789", country: "GR" } };
const findSent = vi.fn();
let integration: Record<string, unknown>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  await db
    .update(organisations)
    .set({ taxId: "123456789" })
    .where(eq(organisations.id, orgA));
  [{ id: contactA }] = await db
    .insert(contacts)
    .values({ orgId: orgA, displayName: "Live Name" })
    .returning({ id: contacts.id });
  await db.insert(countryIntegrationCredentials).values({
    orgId: orgA,
    countryCode: "GR",
    kind: "mydata",
    configJson: {},
    isActive: true,
  });
});
afterAll(() => teardown());

beforeEach(() => {
  activity.failNext = false;
  submit.mockReset().mockImplementation(async () => {
    assertOutsideTenantScope("submit");
    return { ok: true, externalId: "MARK-1" };
  });
  submitCreditNote
    .mockReset()
    .mockResolvedValue({ ok: true, externalId: "MARK-2" });
  validate.mockReset().mockResolvedValue({ ok: true });
  findSent.mockReset().mockResolvedValue({ state: "not_found" });
  integration = {
    kind: "mydata",
    label: "Stub",
    requiresCredentials: false,
    submit,
    submitCreditNote,
    validate,
    findSent,
  };
  getProviderMock.mockImplementation(() => ({
    code: "GR",
    integrations: [integration],
  }));
});

const send = (orgId: string, documentId: string) =>
  submitDocument(
    { orgId, documentId, userId: null },
    { inOrg: (id, fn, o) => inOrg(id, fn, { ...o, base: db }) },
  );

const line = (over: Record<string, unknown> = {}) => ({
  name: "Work",
  quantity: "1",
  unitPrice: "10.00",
  taxes: [{ taxType: "vat" as const, categoryCode: "S", rate: "24" }],
  ...over,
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
    issueDate: "2026-02-10",
    currencyCode: "EUR",
    exchangeRate: "1",
    content: { mode: "computed", lines: [line()] },
    ...over,
  };
  return (await asApp(db, input.orgId, (tx) => createDocument(tx, input))).id;
}

const attempts = (id: string) =>
  db.select().from(submissions).where(eq(submissions.documentId, id));
const entries = (id: string) =>
  db
    .select({ type: activities.type })
    .from(activities)
    .where(and(eq(activities.entityId, id), eq(activities.orgId, orgA)));

async function credit(parent: string, over: Partial<NewDocument> = {}) {
  const id = await issue({ kind: "credit_note", reason: "return", ...over });
  await asApp(db, orgA, (tx) =>
    createDocumentLink(tx, {
      orgId: orgA,
      fromDocumentId: id,
      toDocumentId: parent,
      type: "credits",
      amount: "1.00",
    }),
  );
  return id;
}

describe("submitDocument: outcomes and their records", () => {
  it("a call that throws is stored as failed with its message, never as confirmed", async () => {
    submit.mockRejectedValue(new Error("boom"));
    const id = await issue();
    expect(await send(orgA, id)).toMatchObject([{ ok: false, error: "boom" }]);
    const [row] = await attempts(id);
    expect(row).toMatchObject({
      status: STATUS.FAILED,
      errorMessage: "boom",
      attemptCount: 1,
      externalId: null,
    });
    expect((await entries(id)).map((e) => e.type)).toEqual([
      "mydata.submitted",
      "mydata.failed",
    ]);
  });

  it("a confirmed send writes the submitted and the confirmed entry", async () => {
    const id = await issue();
    await send(orgA, id);
    expect((await entries(id)).map((e) => e.type)).toEqual([
      "mydata.submitted",
      "mydata.confirmed",
    ]);
  });

  it("C-7: a failing activity leaves no pending attempt", async () => {
    const id = await issue();
    activity.failNext = true;
    await expect(send(orgA, id)).rejects.toThrow("activity write failed");
    expect(await attempts(id)).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled();
    // Nothing is stuck: the next send goes through.
    expect(await send(orgA, id)).toMatchObject([{ ok: true }]);
  });

  it("missing credentials: no call, no attempt row", async () => {
    integration.requiresCredentials = true;
    const id = await issue({ orgId: orgA });
    await db
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.orgId, orgA));
    try {
      expect(await send(orgA, id)).toMatchObject([
        {
          ok: false,
          errorCode: "NO_CREDENTIALS",
          error: "No Stub credentials",
        },
      ]);
    } finally {
      await db
        .update(countryIntegrationCredentials)
        .set({ isActive: true })
        .where(eq(countryIntegrationCredentials.orgId, orgA));
    }
    expect(submit).not.toHaveBeenCalled();
    expect(await attempts(id)).toHaveLength(0);
  });

  it("C-8: an integration that cannot send credit notes is skipped, as on the old path", async () => {
    delete integration.submitCreditNote;
    const parent = await issue();
    const id = await credit(parent);
    expect(await send(orgA, id)).toEqual([]);
    expect(await attempts(id)).toHaveLength(0);
  });
});

describe("submitDocument: refused before any call", () => {
  it("a failed check stops the send and is stored with no call counted", async () => {
    validate.mockResolvedValue({ ok: false, errors: ["bad lines"] });
    const id = await issue();
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, error: "bad lines" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await attempts(id)).toMatchObject([
      { status: STATUS.FAILED, attemptCount: 0, errorMessage: "bad lines" },
    ]);
  });

  it("C-6: a credit note is checked like an invoice: a 0% line is refused with no call", async () => {
    validate.mockImplementation(
      async (input: { items: { taxRate: string }[] }) =>
        input.items.some((i) => Number(i.taxRate) === 0)
          ? { ok: false, errors: ["zero rated"] }
          : { ok: true },
    );
    const parent = await issue();
    await send(orgA, parent);
    const zero = await credit(parent, {
      content: {
        mode: "computed",
        lines: [
          line({ taxes: [{ taxType: "vat", categoryCode: "Z", rate: "0" }] }),
        ],
      },
    });
    expect(await send(orgA, zero)).toMatchObject([
      { ok: false, error: "zero rated" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
    expect(await attempts(zero)).toMatchObject([
      { status: STATUS.FAILED, attemptCount: 0 },
    ]);
  });

  it("a line with no VAT rate (category O) reaches the check as rate 0, never as 24", async () => {
    const id = await issue({
      content: {
        mode: "computed",
        lines: [
          line({
            taxes: [
              {
                taxType: "vat",
                categoryCode: "O",
                rate: null,
                exemptionReasonText: "Outside the scope",
              },
            ],
          }),
        ],
      },
    });
    await send(orgA, id);
    expect(validate.mock.calls[0][0].items[0]).toMatchObject({ taxRate: "0" });
  });

  it("a 0% line reaches the check and the send with its category and reason code", async () => {
    const id = await issue({
      content: {
        mode: "computed",
        lines: [
          line({
            taxes: [
              {
                taxType: "vat",
                categoryCode: "G",
                rate: "0",
                exemptionReasonCode: "VATEX-EU-G",
              },
            ],
          }),
        ],
      },
    });
    await send(orgA, id);
    const expected = {
      vatCategoryCode: "G",
      exemptionReasonCode: "VATEX-EU-G",
    };
    expect(validate.mock.calls[0][0].items[0]).toMatchObject(expected);
    expect(submit.mock.calls[0][0].items[0]).toMatchObject(expected);
  });

  it("C-6: the credited invoice's mark counts only from a confirmed attempt", async () => {
    const parent = await issue();
    // A failed attempt that carries an id is not a confirmation.
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "mydata",
      documentId: parent,
      status: STATUS.FAILED,
      externalId: "NOT-CONFIRMED",
      attemptCount: 1,
    });
    const unconfirmed = await credit(parent);
    expect(await send(orgA, unconfirmed)).toMatchObject([
      { ok: false, errorCode: "PARENT_NOT_CONFIRMED" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
    expect(await attempts(unconfirmed)).toMatchObject([
      {
        status: STATUS.FAILED,
        attemptCount: 0,
        errorCode: "PARENT_NOT_CONFIRMED",
      },
    ]);
  });

  it("the frozen country and a service unit reach the integration", async () => {
    const id = await issue({
      counterpartyCountry: "DE",
      content: { mode: "computed", lines: [line({ unitCode: "HUR" }), line()] },
    });
    await send(orgA, id);
    const input = submit.mock.calls[0][0];
    expect(input.invoice.contactCountryCode).toBe("DE");
    expect(input.items.map((i: { unit: string | null }) => i.unit)).toEqual([
      "service",
      null,
    ]);
  });

  it("another organisation's document is not found: nothing is read into a call", async () => {
    const id = await issue();
    expect(await send(orgB, id)).toMatchObject([
      { ok: false, error: "Not found" },
    ]);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("submitDocument: the outcome belongs to the attempt that made it", () => {
  it("C-11: a slow failing call does not undo the attempt that took over and confirmed", async () => {
    const id = await issue();
    let second: unknown;
    submit.mockReset();
    submit.mockImplementationOnce(async () => {
      // This attempt goes stale; another send checks, finds nothing and confirms.
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
        .where(eq(submissions.documentId, id));
      submit.mockResolvedValueOnce({ ok: true, externalId: "MARK-2" });
      second = await send(orgA, id);
      throw new Error("late failure");
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(second).toMatchObject([{ ok: true }]);
    const rows = await attempts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "MARK-2",
    });
    expect((await entries(id)).map((e) => e.type)).not.toContain(
      "mydata.failed",
    );
  });

  it("C-11: an answer after the attempt was taken over writes nothing", async () => {
    const id = await issue();
    submit.mockReset().mockImplementationOnce(async () => {
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() + 5000) })
        .where(eq(submissions.documentId, id));
      return { ok: true, externalId: "MARK-3" };
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(await attempts(id)).toMatchObject([
      { status: STATUS.PENDING, externalId: null },
    ]);
  });

  it("an attempt that never got an outcome is checked again after 15 minutes", async () => {
    const id = await issue();
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "mydata",
      documentId: id,
      status: STATUS.PENDING,
      requestJson: SENT,
      updatedAt: new Date(Date.now() - 16 * 60 * 1000),
    });
    expect(await send(orgA, id)).toMatchObject([{ ok: true }]);
    expect(findSent).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("C-12: confirmed for a document voided during the send: the copy stays confirmed and the answer says to cancel", async () => {
    const id = await issue();
    submit.mockReset();
    submit.mockImplementationOnce(async () => {
      await db
        .update(documents)
        .set({ status: "void", voidedAt: new Date(), voidReason: "mistake" })
        .where(eq(documents.id, id));
      return { ok: true, externalId: "MARK-V" };
    });
    expect(await send(orgA, id)).toMatchObject([
      {
        ok: false,
        errorCode: "VOIDED_DURING_SEND",
        externalId: "MARK-V",
      },
    ]);
    const rows = await attempts(id);
    expect(rows[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "MARK-V",
    });
  });

  it("C-12: confirmed for a document that stays issued is a plain success", async () => {
    const id = await issue();
    expect(await send(orgA, id)).toMatchObject([{ ok: true }]);
  });

  /** A document with an attempt that never got an outcome for 16 minutes. */
  async function staleAttempt() {
    const id = await issue();
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "mydata",
      documentId: id,
      status: STATUS.PENDING,
      requestJson: SENT,
      updatedAt: new Date(Date.now() - 16 * 60 * 1000),
    });
    return id;
  }
  const goStale = (id: string) =>
    db
      .update(submissions)
      .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
      .where(eq(submissions.documentId, id));

  it("E-2: a lookup that stalls past the limit and loses the claim does not send", async () => {
    const id = await staleAttempt();
    let second: unknown;
    findSent.mockReset();
    findSent.mockImplementationOnce(async () => {
      await goStale(id);
      findSent.mockResolvedValue({ state: "not_found" });
      second = await send(orgA, id);
      return { state: "not_found" };
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(second).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("E-2: a late unknown never turns a confirmed copy into failed", async () => {
    const id = await staleAttempt();
    let second: unknown;
    findSent.mockReset();
    findSent.mockImplementationOnce(async () => {
      await goStale(id);
      findSent.mockResolvedValue({ state: "not_found" });
      second = await send(orgA, id);
      return { state: "unknown" };
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(second).toMatchObject([{ ok: true }]);
    expect(await attempts(id)).toMatchObject([
      { status: STATUS.CONFIRMED, externalId: "MARK-1" },
    ]);
  });

  it("E-2: found at the authority for a document voided during the lookup says to cancel", async () => {
    const id = await staleAttempt();
    findSent.mockReset();
    findSent.mockImplementationOnce(async () => {
      await db
        .update(documents)
        .set({ status: "void", voidedAt: new Date(), voidReason: "mistake" })
        .where(eq(documents.id, id));
      return { state: "found", externalId: "MARK-F" };
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "VOIDED_DURING_SEND", externalId: "MARK-F" },
    ]);
    expect(await attempts(id)).toMatchObject([
      { status: STATUS.CONFIRMED, externalId: "MARK-F" },
    ]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("E-2: a lookup that returns while the attempt that took over still runs does not send", async () => {
    const id = await staleAttempt();
    let release!: () => void;
    let started!: () => void;
    const bRunning = new Promise<void>((r) => (started = r));
    const gate = new Promise<void>((r) => (release = r));
    submit.mockReset().mockImplementationOnce(async () => {
      started();
      await gate;
      return { ok: true, externalId: "MARK-B" };
    });
    let second: Promise<unknown> | undefined;
    findSent.mockReset();
    findSent.mockImplementationOnce(async () => {
      await goStale(id);
      findSent.mockResolvedValue({ state: "not_found" });
      second = send(orgA, id);
      await bRunning;
      return { state: "not_found" };
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    release();
    expect(await second).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("E-3: a refusal of the authority is stored with its code, message and proof", async () => {
    const id = await issue();
    submit.mockResolvedValue({
      ok: false,
      errorCode: "228",
      errorMessage: "Refused",
      requestPayload: { xml: "<q/>" },
      responsePayload: { xml: "<r/>" },
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "228", error: "Refused" },
    ]);
    expect(await attempts(id)).toMatchObject([
      {
        status: STATUS.FAILED,
        errorCode: "228",
        errorMessage: "Refused",
        attemptCount: 1,
        requestJson: { xml: "<q/>" },
        responseJson: { xml: "<r/>" },
      },
    ]);
    expect((await entries(id)).map((e) => e.type)).toContain("mydata.failed");
  });

  it("E-6: a send after a lookup writes the submitted entry with the attempt", async () => {
    const id = await staleAttempt();
    expect(await send(orgA, id)).toMatchObject([{ ok: true }]);
    const types = (await entries(id)).map((e) => e.type);
    expect(types.filter((t) => t === "mydata.submitted")).toHaveLength(1);
    expect(types).toContain("mydata.confirmed");
  });

  it("E-8: a tax ID changed between an unclear send and the retry: found counts, not found is unknown, nothing is sent twice", async () => {
    const id = await issue();
    submit.mockReset();
    submit.mockResolvedValueOnce({
      ok: false,
      errorCode: "SEND_UNCLEAR",
      errorMessage: "timeout",
    });
    await send(orgA, id);
    expect((await attempts(id))[0].requestJson).toMatchObject({
      sentIssuer: { taxId: "123456789" },
    });
    await db
      .update(organisations)
      .set({ taxId: "999999999" })
      .where(eq(organisations.id, orgA));
    try {
      // Another tax ID could not have found it: "not found" says nothing.
      expect(await send(orgA, id)).toMatchObject([
        { ok: false, errorCode: "SEND_NEEDS_CHECK" },
      ]);
      expect(findSent).toHaveBeenCalledWith(
        expect.objectContaining({ orgTaxId: "123456789" }),
      );
      expect(submit).toHaveBeenCalledTimes(1);
      // "Found" still counts, with no second send.
      findSent.mockResolvedValue({ state: "found", externalId: "MARK-S" });
      expect(await send(orgA, id)).toMatchObject([
        { ok: true, externalId: "MARK-S" },
      ]);
      expect(submit).toHaveBeenCalledTimes(1);
    } finally {
      await db
        .update(organisations)
        .set({ taxId: "123456789" })
        .where(eq(organisations.id, orgA));
    }
  });

  it("E-9: other credentials or another environment: not found is unknown, found counts, a reopen keeps the identity of the unclear send", async () => {
    const id = await issue();
    let account: string | null = "production:aaaa";
    integration.accountOf = () => account;
    submit.mockReset();
    submit.mockResolvedValueOnce({
      ok: false,
      errorCode: "SEND_UNCLEAR",
      errorMessage: "timeout",
    });
    await send(orgA, id);
    expect((await attempts(id))[0].requestJson).toMatchObject({
      sentIssuer: { account: "production:aaaa" },
    });
    // Credentials replaced, then the environment switched: no "not found".
    for (const other of ["production:bbbb", "sandbox:aaaa", null]) {
      account = other;
      expect(await send(orgA, id)).toMatchObject([
        { ok: false, errorCode: "SEND_NEEDS_CHECK" },
      ]);
      expect((await attempts(id))[0].requestJson).toMatchObject({
        sentIssuer: { account: "production:aaaa" },
      });
    }
    expect(submit).toHaveBeenCalledTimes(1);
    // The same account says "not found" with confidence: one more send, stored under it.
    account = "production:aaaa";
    submit.mockResolvedValue({ ok: true, externalId: "MARK-A" });
    expect(await send(orgA, id)).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("E-8: an attempt from before the issuer was stored is unknown, nothing is sent", async () => {
    const id = await issue();
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "mydata",
      documentId: id,
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    expect(await send(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
});
