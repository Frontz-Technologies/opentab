import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  creditNotes,
  countryIntegrationSubmissions,
  countryIntegrationCredentials,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";

// Submit must write the credit-note UUID to credit_note_id and leave invoice_id
// null: invoice_id has an FK to invoice(id), so a credit-note UUID there fails.

const { dbHolder, getProviderMock, recordActivityMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getProviderMock: vi.fn(),
  recordActivityMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/country", () => ({
  getCountryProvider: getProviderMock,
}));

vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));

import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("submitCreditNoteThroughPlugins", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;
  let creditNoteId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test Org",
        slug: "test-org-cn-submit",
        countryCode: "GR",
      })
      .returning();
    orgId = org.id;

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Test Client" })
      .returning();
    contactId = contact.id;

    const [cn] = await ctx.db
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: "CN-0001",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    creditNoteId = cn.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("inserts the submission row with creditNoteId set, NOT invoiceId — no FK violation", async () => {
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submitCreditNote: vi.fn().mockResolvedValue({
            ok: true,
            externalId: "MARK-12345",
            qrUrl: "https://aade.example/qr",
          }),
        },
      ],
    });

    const results = await submitCreditNoteThroughPlugins(
      creditNoteId,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );

    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(results[0].kind).toBe("mydata");
    expect(results[0].externalId).toBe("MARK-12345");

    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.id, results[0].submissionId!));

    expect(row).toBeDefined();
    expect(row.creditNoteId).toBe(creditNoteId);
    expect(row.invoiceId).toBeNull();
    expect(row.status).toBe(COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED);
    expect(row.externalId).toBe("MARK-12345");
  });

  it("writes a FAILED row (still with creditNoteId) when the integration returns ok:false", async () => {
    const [cn2] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: "CN-0002",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();

    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submitCreditNote: vi.fn().mockResolvedValue({
            ok: false,
            errorCode: "AADE_VAL_001",
            errorMessage: "Validation failed",
          }),
        },
      ],
    });

    const results = await submitCreditNoteThroughPlugins(
      cn2.id,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );

    expect(results[0].ok).toBe(false);

    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.id, results[0].submissionId!));

    expect(row.creditNoteId).toBe(cn2.id);
    expect(row.invoiceId).toBeNull();
    expect(row.status).toBe(COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED);
    expect(row.errorCode).toBe("AADE_VAL_001");
  });

  it("F-1: a late failure of a stalled send does not overwrite a confirmed row", async () => {
    const [cn3] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: "CN-0003",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    let release!: (value: unknown) => void;
    const send = vi.fn(() => new Promise((resolve) => (release = resolve)));
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submitCreditNote: send,
        },
      ],
    });
    const stalled = submitCreditNoteThroughPlugins(
      cn3.id,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await dbHolder.current
      .update(countryIntegrationSubmissions)
      .set({
        status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
        externalId: "MARK-77",
        updatedAt: new Date(Date.now() + 1000),
      })
      .where(eq(countryIntegrationSubmissions.creditNoteId, cn3.id));
    release({ ok: false, errorCode: "HTTP_400", errorMessage: "late" });
    await stalled;
    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.creditNoteId, cn3.id));
    expect(row).toMatchObject({
      status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
      externalId: "MARK-77",
      errorCode: null,
    });
  });

  it.each([
    ["a late answer", "ok"],
    ["a late throw", "throw"],
  ])(
    "(c) %s of a send another call took over writes no row, no activity, and answers taken over",
    async (_name, how) => {
      const [cn] = await dbHolder.current
        .insert(creditNotes)
        .values({
          orgId,
          contactId,
          creditNoteNumber: `CN-LATE-${how}`,
          status: CREDIT_NOTE_STATUS.SENT,
          issueDate: "2026-04-25",
          contactName: "Test Client",
          reason: CREDIT_NOTE_REASON.RETURN,
        })
        .returning();
      let release!: (value: unknown) => void;
      let fail!: (error: Error) => void;
      const send = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            release = resolve;
            fail = reject;
          }),
      );
      getProviderMock.mockReturnValue({
        code: "GR",
        integrations: [
          {
            kind: "mydata",
            label: "myDATA stub",
            requiresCredentials: false,
            submitCreditNote: send,
          },
        ],
      });
      const stalled = submitCreditNoteThroughPlugins(
        cn.id,
        { id: orgId, taxId: "123456789", countryCode: "GR" },
        null,
      );
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await dbHolder.current
        .update(countryIntegrationSubmissions)
        .set({ updatedAt: new Date(Date.now() + 1000) })
        .where(eq(countryIntegrationSubmissions.creditNoteId, cn.id));
      recordActivityMock.mockClear();
      if (how === "ok") release({ ok: true, externalId: "LATE" });
      else fail(new Error("socket hang up"));
      expect(await stalled).toMatchObject([
        { ok: false, errorCode: "SEND_IN_PROGRESS" },
      ]);
      const [row] = await dbHolder.current
        .select()
        .from(countryIntegrationSubmissions)
        .where(eq(countryIntegrationSubmissions.creditNoteId, cn.id));
      expect(row).toMatchObject({
        status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.PENDING,
        externalId: null,
        errorMessage: null,
      });
      expect(recordActivityMock).not.toHaveBeenCalled();
    },
  );

  it("F-3: an unclear send of a credit note, which has no lookup, says to check with the authority", async () => {
    const [cn4] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: "CN-0004",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await dbHolder.current.insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      creditNoteId: cn4.id,
      status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
    const send = vi.fn();
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submitCreditNote: send,
        },
      ],
    });
    const results = await submitCreditNoteThroughPlugins(
      cn4.id,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it("F-4: the issuer with its account is stored at open and kept after the outcome", async () => {
    const [cn5] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: "CN-0005",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    const issuerOf = async () =>
      (
        (
          await dbHolder.current
            .select()
            .from(countryIntegrationSubmissions)
            .where(eq(countryIntegrationSubmissions.creditNoteId, cn5.id))
        )[0].requestJson as { sentIssuer?: unknown } | null
      )?.sentIssuer;
    await dbHolder.current.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: { k: 1 },
      isActive: true,
    });
    const seen: unknown[] = [];
    const send = vi.fn(async () => {
      seen.push(await issuerOf());
      return { ok: true, externalId: "MARK-5", requestPayload: { a: 1 } };
    });
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: true,
          accountOf: (c: unknown) => (c ? "acct:1" : null),
          submitCreditNote: send,
        },
      ],
    });
    await submitCreditNoteThroughPlugins(
      cn5.id,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );
    const issuer = { taxId: "123456789", country: "GR", account: "acct:1" };
    expect(seen).toEqual([issuer]);
    expect(await issuerOf()).toEqual(issuer);
  });
});
