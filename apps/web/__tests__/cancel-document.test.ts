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
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  organisations,
} from "@opentab/db/schema";
import { assertOutsideTenantScope, inOrg } from "@/lib/tenancy";
import { createDocument, type NewDocument } from "@/lib/books";
import { asApp, createOrg } from "./books/writer-fixtures";

// The integration is a stub: nothing here calls a tax authority.
const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country/provider", () => ({
  getCountryProvider: getProviderMock,
}));
vi.mock("@/lib/db", () => ({
  get db(): never {
    throw new Error("the shared db must not be used by cancelDocument");
  },
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { cancelDocument } from "../lib/country/cancel-document";
import { processSendDocument } from "../lib/worker/send-document";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
const cancel = vi.fn();
const findSent = vi.fn();

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  await db
    .update(organisations)
    .set({ taxId: "123456789" })
    .where(eq(organisations.id, orgA));
  await db.insert(countryIntegrationCredentials).values({
    orgId: orgA,
    countryCode: "GR",
    kind: "stub",
    configJson: {},
    isActive: true,
  });
  getProviderMock.mockReturnValue({
    code: "GR",
    integrations: [
      {
        kind: "stub",
        label: "Stub",
        requiresCredentials: false,
        cancel,
        findSent,
      },
    ],
  });
});
afterAll(() => teardown());

beforeEach(() => {
  beforeScope = null;
  findSent.mockReset().mockResolvedValue({ state: "unknown" });
  cancel.mockReset().mockImplementation(async () => {
    assertOutsideTenantScope("cancel");
    return { ok: true };
  });
});

async function issue(over: Partial<NewDocument> = {}) {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId: orgA, displayName: "Client" })
    .returning({ id: contacts.id });
  const input: NewDocument = {
    orgId: orgA,
    kind: "invoice",
    origin: "import",
    status: "issued",
    contactId: contact.id,
    issueDate: "2026-02-10",
    currencyCode: "EUR",
    exchangeRate: "1",
    content: {
      mode: "computed",
      lines: [
        {
          name: "Work",
          quantity: "1",
          unitPrice: "10.00",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    },
    ...over,
  };
  const { id } = await asApp(db, orgA, (tx) => createDocument(tx, input));
  await db.insert(submissions).values({
    orgId: orgA,
    countryCode: "GR",
    kind: "stub",
    documentId: id,
    status: STATUS.CONFIRMED,
    externalId: "MARK-5",
    attemptCount: 1,
  });
  return id;
}

const scopes = vi.fn();
/** Runs before the n-th scope (1 = the first read): a way to force another call in between. */
let beforeScope: ((n: number) => Promise<void>) | null = null;
let scopeCount = 0;
const cancelAs = (orgId: string, documentId: string) => {
  scopeCount = 0;
  return cancelDocument(
    { orgId, documentId, userId: null },
    {
      inOrg: async (id, fn, o) => {
        scopes();
        await beforeScope?.(++scopeCount);
        return inOrg(id, fn, { ...o, base: db });
      },
    },
  );
};

/** An invoice of organisation A, issued and then voided: the state a cancel needs. */
async function voided() {
  const id = await issue();
  await db
    .update(documents)
    .set({ status: "void" })
    .where(eq(documents.id, id));
  return id;
}

const copyOf = async (id: string) =>
  (
    await db.select().from(submissions).where(eq(submissions.documentId, id))
  )[0];

describe("cancelDocument", () => {
  it("only a void invoice of the organisation, issued by OpenTab, reaches the integration", async () => {
    const credit = await issue({ kind: "credit_note", reason: "return" });
    const elsewhere = await voided();
    await db
      .update(documents)
      .set({ issuer: "external", seriesId: null })
      .where(eq(documents.id, elsewhere));
    const mine = await voided();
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

  it("C-1: the call runs with no scope open and its outcome is stored in its own scope", async () => {
    const id = await voided();
    scopes.mockClear();
    const results = await cancelAs(orgA, id);
    expect(results).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledTimes(1);
    // read, claim, store: three short scopes, none of them open during the call
    expect(scopes).toHaveBeenCalledTimes(3);
    expect((await copyOf(id)).status).toBe(STATUS.CANCELLED);
    // an error in the caller after the call never rolls the stored outcome back
    await expect(
      cancelAs(orgA, id).then(() => {
        throw new Error("later failure");
      }),
    ).rejects.toThrow("later failure");
    expect((await copyOf(id)).status).toBe(STATUS.CANCELLED);
  });

  it("C-2: an invoice that is not void is never cancelled", async () => {
    const id = await issue();
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_NOT_VOID" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect((await copyOf(id)).status).toBe(STATUS.CONFIRMED);
  });

  it("C-2: a cancel during a cancel says so and makes no second call", async () => {
    const id = await voided();
    let inner: unknown;
    cancel.mockImplementationOnce(async () => {
      inner = await cancelAs(orgA, id);
      return { ok: true };
    });
    expect(await cancelAs(orgA, id)).toMatchObject([{ ok: true }]);
    expect(inner).toMatchObject([
      { ok: false, errorCode: "CANCEL_IN_PROGRESS" },
    ]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("C-2: a send still running answers with a typed code, not an empty list", async () => {
    const id = await voided();
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "stub",
      documentId: id,
      status: STATUS.PENDING,
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("a cancel the authority refuses, or that throws, leaves the copy confirmed", async () => {
    const id = await voided();
    cancel.mockResolvedValueOnce({ ok: false, errorMessage: "no" });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_FAILED" },
    ]);
    expect((await copyOf(id)).status).toBe(STATUS.CONFIRMED);
    cancel.mockRejectedValueOnce(new Error("boom"));
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_FAILED", error: "boom" },
    ]);
    expect((await copyOf(id)).status).toBe(STATUS.CONFIRMED);
    expect(await cancelAs(orgA, id)).toMatchObject([{ ok: true }]);
  });

  it("a cancel with no answer for 15 minutes may be claimed again; a fresh one may not", async () => {
    const id = await voided();
    await db
      .update(submissions)
      .set({ status: STATUS.CANCELLING })
      .where(eq(submissions.documentId, id));
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    await db
      .update(submissions)
      .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
      .where(eq(submissions.documentId, id));
    expect(await cancelAs(orgA, id)).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("C-11: a slow failing cancel does not undo a cancel another call finished meanwhile", async () => {
    const id = await voided();
    let second: unknown;
    cancel.mockImplementationOnce(async () => {
      // This claim goes stale and another call takes the copy over.
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
        .where(eq(submissions.documentId, id));
      second = await cancelAs(orgA, id);
      return { ok: false, errorMessage: "late failure" };
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_IN_PROGRESS" },
    ]);
    expect(second).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect((await copyOf(id)).status).toBe(STATUS.CANCELLED);
  });

  it("C-11: an outcome after the claim was taken over writes nothing", async () => {
    const id = await voided();
    cancel.mockImplementationOnce(async () => {
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() + 1000) })
        .where(eq(submissions.documentId, id));
      return { ok: true };
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "CANCEL_IN_PROGRESS" },
    ]);
    expect((await copyOf(id)).status).toBe(STATUS.CANCELLING);
  });

  /** A void invoice whose only attempt is the given one (none confirmed). */
  async function voidedWith(attempt: Partial<typeof submissions.$inferInsert>) {
    const id = await voided();
    await db.delete(submissions).where(eq(submissions.documentId, id));
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "stub",
      documentId: id,
      requestJson: { sentIssuer: { taxId: "123456789", country: "GR" } },
      ...attempt,
    });
    return id;
  }

  it("C-12: a cancel during a send, with no confirmed copy yet, says the send is running", async () => {
    const id = await voidedWith({ status: STATUS.PENDING });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("C-12: after an unclear send (failed or pending for 15 minutes) the answer says so, nothing is cancelled", async () => {
    const failed = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    expect(await cancelAs(orgA, failed)).toMatchObject([
      { ok: false, errorCode: "SEND_UNCLEAR" },
    ]);
    const stale = await voidedWith({
      status: STATUS.PENDING,
      updatedAt: new Date(Date.now() - 16 * 60 * 1000),
    });
    expect(await cancelAs(orgA, stale)).toMatchObject([
      { ok: false, errorCode: "SEND_UNCLEAR" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("C-12: a clear refusal or a check that stopped the send means nothing to cancel", async () => {
    const refused = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "228",
      responseJson: { xml: "<r/>" },
      attemptCount: 1,
    });
    const early = await voidedWith({ status: STATUS.FAILED, attemptCount: 0 });
    expect(await cancelAs(orgA, refused)).toEqual([]);
    expect(await cancelAs(orgA, early)).toEqual([]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("C-12: a refusal before any call, newer than the confirmed copy, does not hide the copy", async () => {
    const id = await voided();
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "stub",
      documentId: id,
      status: STATUS.FAILED,
      attemptCount: 0,
      createdAt: new Date(Date.now() + 1000),
    });
    expect(await cancelAs(orgA, id)).toMatchObject([{ ok: true }]);
  });

  it("E-5: an unclear send of a void invoice is looked up: found is cancelled, not found is nothing, unknown is tried later", async () => {
    const unclear = {
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    };
    const found = await voidedWith(unclear);
    findSent.mockResolvedValue({ state: "found", externalId: "MARK-F" });
    expect(await cancelAs(orgA, found)).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "MARK-F" }),
    );
    expect(await copyOf(found)).toMatchObject({
      status: STATUS.CANCELLED,
      externalId: "MARK-F",
    });

    cancel.mockClear();
    const missing = await voidedWith(unclear);
    findSent.mockResolvedValue({ state: "not_found" });
    expect(await cancelAs(orgA, missing)).toEqual([]);

    const unknown = await voidedWith(unclear);
    findSent.mockResolvedValue({ state: "unknown" });
    expect(await cancelAs(orgA, unknown)).toMatchObject([
      { ok: false, errorCode: "SEND_UNCLEAR" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("E-6: a send that opened an attempt after the cancel read the copy stops the claim", async () => {
    const id = await voided();
    // Another attempt of the document is running now, whatever its kind.
    await db.insert(submissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "other",
      documentId: id,
      status: STATUS.PENDING,
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect((await copyOf(id)).status).toBe(STATUS.CONFIRMED);
  });

  it("E-7: the lookup holds the row with a claim; a row taken over meanwhile is never written, nothing is cancelled", async () => {
    const id = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    findSent.mockImplementationOnce(async () => {
      // Held during the lookup: a resend or a second cancel is told it runs.
      expect((await copyOf(id)).status).toBe(STATUS.PENDING);
      await db
        .update(submissions)
        .set({
          status: STATUS.CONFIRMED,
          externalId: "MARK-OTHER",
          updatedAt: new Date(Date.now() + 1000),
        })
        .where(eq(submissions.documentId, id));
      return { state: "found", externalId: "MARK-L" };
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect(await copyOf(id)).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "MARK-OTHER",
    });
  });

  it("F-4: a claim another call renewed (still pending, new time stamp) is never written", async () => {
    const id = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    findSent.mockImplementationOnce(async () => {
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() + 1000) })
        .where(eq(submissions.documentId, id));
      return { state: "found", externalId: "MARK-L" };
    });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect((await copyOf(id)).status).toBe(STATUS.PENDING);
  });

  it("E-7: a row that another call took before the claim is never looked up or cancelled", async () => {
    const id = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    beforeScope = async (n) => {
      if (n !== 2) return;
      await db
        .update(submissions)
        .set({
          status: STATUS.CONFIRMED,
          externalId: "MARK-OTHER",
          errorCode: null,
        })
        .where(eq(submissions.documentId, id));
    };
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(findSent).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("E-9: under another account the cancel's lookup cannot say not found", async () => {
    const id = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
      requestJson: {
        sentIssuer: {
          taxId: "123456789",
          country: "GR",
          account: "sandbox:aaaa",
        },
      },
    });
    findSent.mockResolvedValue({ state: "not_found" });
    expect(await cancelAs(orgA, id)).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });
  it("an unclear send with a lookup but no credentials says the credentials are missing, not that no check can help", async () => {
    const id = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    const [creds] = await db
      .delete(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgA))
      .returning();
    try {
      expect(await cancelAs(orgA, id)).toMatchObject([
        { ok: false, errorCode: "NO_CREDENTIALS" },
      ]);
    } finally {
      await db.insert(countryIntegrationCredentials).values(creds);
    }
    expect(findSent).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("a lookup that cannot settle (stuck) asks for a person; a plain unknown stays unclear", async () => {
    const stuck = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    findSent.mockResolvedValue({ state: "unknown", stuck: true });
    expect(await cancelAs(orgA, stuck)).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    const plain = await voidedWith({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    findSent.mockResolvedValue({ state: "unknown" });
    expect(await cancelAs(orgA, plain)).toMatchObject([
      { ok: false, errorCode: "SEND_UNCLEAR" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("direct submission off", () => {
  it.each([
    ["", "unset"],
    ["off", "off"],
  ])(
    "voiding an invoice with a confirmed copy cancels nothing (%s: %s)",
    async (value) => {
      const id = await voided();
      const before = await copyOf(id);
      vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", value);
      try {
        expect(await cancelAs(orgA, id)).toMatchObject([
          { ok: false, errorCode: "DIRECT_SUBMISSION_DISABLED" },
        ]);
      } finally {
        vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
      }
      expect(cancel).not.toHaveBeenCalled();
      expect(findSent).not.toHaveBeenCalled();
      expect(await copyOf(id)).toEqual(before);
    },
  );

  it("a cancel job reaches no transport and ends without a retry", async () => {
    const id = await voided();
    const before = await copyOf(id);
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    try {
      await expect(
        processSendDocument(
          { orgId: orgA, documentId: id, userId: null, task: "cancel" },
          {
            inOrg: (fn, o) =>
              inOrg({ orgId: orgA, userId: null }, fn, { ...o, base: db }),
          },
        ),
      ).resolves.toMatchObject([
        { ok: false, errorCode: "DIRECT_SUBMISSION_DISABLED" },
      ]);
    } finally {
      vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    }
    expect(cancel).not.toHaveBeenCalled();
    expect(findSent).not.toHaveBeenCalled();
    expect(await copyOf(id)).toEqual(before);
  });
});
