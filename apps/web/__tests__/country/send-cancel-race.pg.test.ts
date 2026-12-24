/**
 * Two connections: a cancel and a send of the same document at the same
 * moment. A cancelled invoice or credit note is never sent, because the send
 * checks the status under the row lock that a cancel also takes. PGlite has one
 * connection, so these run only against real PostgreSQL (TENANCY_PG=1, see
 * tenancy.pg.test.ts); CI fails them there when TENANCY_PG is missing.
 */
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
import { eq, sql } from "drizzle-orm";
import { createDb } from "@opentab/db";
import {
  contacts,
  countryIntegrationSubmissions,
  creditNotes,
  invoices,
  organisations,
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

const { dbHolder, getProviderMock, submitMock, submitCnMock } = vi.hoisted(
  () => ({
    dbHolder: { current: null as unknown },
    getProviderMock: vi.fn(),
    submitMock: vi.fn(),
    submitCnMock: vi.fn(),
  }),
);

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { submitInvoiceThroughPlugins } from "@/lib/country/submit-invoice";
import { submitCreditNoteThroughPlugins } from "@/lib/country/submit-credit-note";

const enabled = process.env.TENANCY_PG === "1";
const orgId = randomUUID();
const orgCtx = { id: orgId, taxId: "123456789", countryCode: "GR" };

let sender: ReturnType<typeof createDb>;
let canceller: ReturnType<typeof createDb>;
let contactId: string;

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

/** Resolves once a statement on `table` waits for a row lock. */
async function sendQueuedOn(table: "invoice" | "credit_note") {
  await vi.waitFor(
    async () => {
      const rows = await canceller.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity
            where cardinality(pg_blocking_pids(pid)) > 0
              and query ilike ${`%from "${table}"%for update%`}`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 5_000 },
  );
}

/** A cancel that has written its status but not yet committed. */
function holdCancel(cancel: (tx: typeof canceller) => Promise<unknown>) {
  let commit!: () => void;
  const gate = new Promise<void>((resolve) => (commit = resolve));
  let written!: () => void;
  const isWritten = new Promise<void>((resolve) => (written = resolve));
  const done = canceller.transaction(async (tx) => {
    await cancel(tx as unknown as typeof canceller);
    written();
    await gate;
  });
  return { commit, isWritten, done };
}

async function newInvoice() {
  const [row] = await sender
    .insert(invoices)
    .values({
      orgId,
      contactId,
      invoiceNumber: `INV-${randomUUID().slice(0, 8)}`,
      issueDate: "2026-04-25",
      contactName: "Race Client",
      status: INVOICE_STATUS.SENT,
    })
    .returning();
  return row.id;
}

async function newCreditNote() {
  const [row] = await sender
    .insert(creditNotes)
    .values({
      orgId,
      contactId,
      creditNoteNumber: `CN-${randomUUID().slice(0, 8)}`,
      issueDate: "2026-04-25",
      contactName: "Race Client",
      reason: CREDIT_NOTE_REASON.RETURN,
      status: CREDIT_NOTE_STATUS.SENT,
    })
    .returning();
  return row.id;
}

const attemptsOf = (column: "invoiceId" | "creditNoteId", id: string) =>
  sender
    .select()
    .from(countryIntegrationSubmissions)
    .where(eq(countryIntegrationSubmissions[column], id));

describe.skipIf(!enabled)("cancel and send at the same moment", () => {
  beforeAll(async () => {
    sender = createDb(process.env.DATABASE_URL!, { max: 4 });
    canceller = createDb(process.env.DATABASE_URL!, { max: 2 });
    dbHolder.current = sender;
    await sender.insert(organisations).values({
      id: orgId,
      name: "Race",
      slug: `race-${orgId}`,
      countryCode: "GR",
    });
    const [contact] = await sender
      .insert(contacts)
      .values({ orgId, displayName: "Race Client" })
      .returning();
    contactId = contact.id;
  });

  beforeEach(() => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    submitMock.mockReset().mockResolvedValue({ ok: true, externalId: "X" });
    submitCnMock.mockReset().mockResolvedValue({ ok: true, externalId: "X" });
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "race-stub",
          label: "Stub",
          requiresCredentials: false,
          submit: submitMock,
          submitCreditNote: submitCnMock,
        },
      ],
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sender
      .delete(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.orgId, orgId));
    await sender.delete(creditNotes).where(eq(creditNotes.orgId, orgId));
    await sender.delete(invoices).where(eq(invoices.orgId, orgId));
    await sender.delete(contacts).where(eq(contacts.orgId, orgId));
    await sender.delete(organisations).where(eq(organisations.id, orgId));
    await canceller.$client.end({ timeout: 5 });
    await sender.$client.end({ timeout: 5 });
  });

  it("an invoice cancelled first is never sent", async () => {
    const id = await newInvoice();
    const cancel = holdCancel((tx) =>
      tx
        .update(invoices)
        .set({ status: INVOICE_STATUS.CANCELLED })
        .where(eq(invoices.id, id)),
    );
    await cancel.isWritten;
    try {
      const send = submitInvoiceThroughPlugins(id, orgCtx);
      await sendQueuedOn("invoice");
      cancel.commit();
      await cancel.done;
      const [result] = await send;
      expect(result.errorCode).toBe("DOCUMENT_NOT_SENDABLE");
    } finally {
      cancel.commit();
    }
    expect(submitMock).not.toHaveBeenCalled();
    expect(await attemptsOf("invoiceId", id)).toHaveLength(0);
  });

  it("an invoice already being sent is sent once, then cancelled", async () => {
    const id = await newInvoice();
    let release!: () => void;
    let inFlight!: () => void;
    const isInFlight = new Promise<void>((resolve) => (inFlight = resolve));
    submitMock.mockImplementation(async () => {
      inFlight();
      await new Promise<void>((resolve) => (release = resolve));
      return { ok: true, externalId: "X" };
    });
    const send = submitInvoiceThroughPlugins(id, orgCtx);
    await isInFlight;
    await canceller
      .update(invoices)
      .set({ status: INVOICE_STATUS.CANCELLED })
      .where(eq(invoices.id, id));
    release();
    expect((await send)[0].ok).toBe(true);
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(await attemptsOf("invoiceId", id)).toHaveLength(1);
  });

  it("a credit note cancelled first is never sent", async () => {
    const id = await newCreditNote();
    const cancel = holdCancel((tx) =>
      tx
        .update(creditNotes)
        .set({ status: CREDIT_NOTE_STATUS.CANCELLED })
        .where(eq(creditNotes.id, id)),
    );
    await cancel.isWritten;
    try {
      const send = submitCreditNoteThroughPlugins(id, orgCtx);
      await sendQueuedOn("credit_note");
      cancel.commit();
      await cancel.done;
      const [result] = await send;
      expect(result.errorCode).toBe("DOCUMENT_NOT_SENDABLE");
    } finally {
      cancel.commit();
    }
    expect(submitCnMock).not.toHaveBeenCalled();
    expect(await attemptsOf("creditNoteId", id)).toHaveLength(0);
  });

  it("a credit note already being sent is sent once, then cancelled", async () => {
    const id = await newCreditNote();
    let release!: () => void;
    let inFlight!: () => void;
    const isInFlight = new Promise<void>((resolve) => (inFlight = resolve));
    submitCnMock.mockImplementation(async () => {
      inFlight();
      await new Promise<void>((resolve) => (release = resolve));
      return { ok: true, externalId: "X" };
    });
    const send = submitCreditNoteThroughPlugins(id, orgCtx);
    await isInFlight;
    await canceller
      .update(creditNotes)
      .set({ status: CREDIT_NOTE_STATUS.CANCELLED })
      .where(eq(creditNotes.id, id));
    release();
    expect((await send)[0].ok).toBe(true);
    expect(submitCnMock).toHaveBeenCalledTimes(1);
    expect(await attemptsOf("creditNoteId", id)).toHaveLength(1);
  });
});
