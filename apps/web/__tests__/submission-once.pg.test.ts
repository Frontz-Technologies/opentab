/**
 * One send at a time per document, on real PostgreSQL (PGlite has one
 * connection, so it cannot overlap two sends). Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database; CI fails the file when TENANCY_PG is
 * missing. The integration is a stub: no tax authority is contacted, and every
 * test fails on a real host.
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
import { eq, inArray, sql } from "drizzle-orm";
import { createDb } from "@opentab/db";
import {
  contacts,
  countryIntegrationSubmissions as submissions,
  creditNotes,
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  invoices,
  INVOICE_STATUS,
  organisations,
} from "@opentab/db/schema";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { db } from "@/lib/db";
import { submitCreditNoteThroughPlugins } from "@/lib/country/submit-credit-note";
import { submitInvoiceThroughPlugins } from "@/lib/country/submit-invoice";
import { backendPid, waitingBehind } from "./helpers/pg-waiters";

/** A promise the test settles by hand: the first call stays open until then. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * Holds the document row `FOR UPDATE` on a third connection, so that sends
 * started meanwhile queue on it. `locked` gives its process; `release` commits.
 */
function holdRow(
  holder: ReturnType<typeof createDb>,
  table: "invoice" | "credit_note",
  id: string,
) {
  const gate = deferred<void>();
  const locked = deferred<number>();
  const done = holder.transaction(async (tx) => {
    await tx.execute(
      sql`select 1 from ${sql.raw(`"${table}"`)} where id = ${id} for update`,
    );
    locked.resolve(await backendPid(tx));
    await gate.promise;
  });
  return { locked: locked.promise, release: gate.resolve, done };
}

describe.skipIf(!enabled)("one send at a time per document", () => {
  let orgId: string;
  let contactId: string;
  let holder: ReturnType<typeof createDb>;
  const submit = vi.fn();
  const submitCreditNote = vi.fn();
  const findSent = vi.fn();

  const org = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });
  const provider = (withLookup: boolean) =>
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "stub",
          label: "Stub",
          requiresCredentials: false,
          submit,
          submitCreditNote,
          ...(withLookup ? { findSent } : {}),
        },
      ],
    });

  async function newInvoice() {
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId,
        invoiceNumber: `INV-${randomUUID().slice(0, 8)}`,
        issueDate: "2026-04-25",
        contactName: "Client",
        status: INVOICE_STATUS.SENT,
      })
      .returning();
    return inv;
  }

  beforeAll(async () => {
    if (!enabled) return;
    holder = createDb(process.env.DATABASE_URL!, { max: 3 });
    const slug = `once-${randomUUID()}`;
    const [row] = await db
      .insert(organisations)
      .values({ name: slug, slug, countryCode: "GR" })
      .returning({ id: organisations.id });
    orgId = row.id;
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning({ id: contacts.id });
    contactId = contact.id;
  });

  afterAll(async () => {
    if (!enabled) return;
    await db.delete(organisations).where(inArray(organisations.id, [orgId]));
  });

  beforeEach(() => {
    submit.mockReset().mockResolvedValue({ ok: true, externalId: "MARK-1" });
    submitCreditNote
      .mockReset()
      .mockResolvedValue({ ok: true, externalId: "MARK-2" });
    findSent.mockReset().mockResolvedValue({ state: "not_found" });
  });

  it("an invoice sent again while the first send is open is not sent twice", async () => {
    provider(false);
    const inv = await newInvoice();
    const release = deferred<{ ok: true; externalId: string }>();
    submit.mockReturnValueOnce(release.promise);

    const first = submitInvoiceThroughPlugins(inv.id, org());
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const second = await submitInvoiceThroughPlugins(inv.id, org());
    release.resolve({ ok: true, externalId: "MARK-1" });
    const firstResult = await first;

    expect(submit).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(firstResult).toMatchObject([{ ok: true }]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.invoiceId, inv.id));
    expect(rows).toHaveLength(1);
  });

  it("two sends queued on the document row make one call, with a lookup too", async () => {
    provider(true);
    const inv = await newInvoice();
    const hold = holdRow(holder, "invoice", inv.id);
    const holderPid = await hold.locked;

    const both = Promise.all([
      submitInvoiceThroughPlugins(inv.id, org()),
      submitInvoiceThroughPlugins(inv.id, org()),
    ]);
    // Both sends must queue on the lock; a send that is not held up has
    // already called the integration.
    let queued = 0;
    await vi.waitFor(async () => {
      queued = await waitingBehind(holder, holderPid);
      expect(queued >= 2 || submit.mock.calls.length > 0).toBe(true);
    });
    hold.release();
    await hold.done;
    const [a, b] = await both;

    expect(queued).toBe(2);
    expect(submit).toHaveBeenCalledTimes(1);
    expect([a[0].ok, b[0].ok].sort()).toEqual([false, true]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.invoiceId, inv.id));
    expect(rows).toHaveLength(1);
  });

  it("the count of queued sends leaves out those on another document", async () => {
    provider(false);
    const [mine, other] = [await newInvoice(), await newInvoice()];
    const holdMine = holdRow(holder, "invoice", mine.id);
    const holdOther = holdRow(holder, "invoice", other.id);
    const [minePid, otherPid] = [await holdMine.locked, await holdOther.locked];

    const send = submitInvoiceThroughPlugins(other.id, org());
    await vi.waitFor(async () =>
      expect(await waitingBehind(holder, otherPid)).toBe(1),
    );
    const behindMine = await waitingBehind(holder, minePid);
    holdMine.release();
    holdOther.release();
    await Promise.all([holdMine.done, holdOther.done, send]);

    expect(behindMine).toBe(0);
  });

  it("a credit note sent again while the first send is open is not sent twice", async () => {
    provider(false);
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: `CN-${randomUUID().slice(0, 8)}`,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    const release = deferred<{ ok: true; externalId: string }>();
    submitCreditNote.mockReturnValueOnce(release.promise);

    const first = submitCreditNoteThroughPlugins(cn.id, org());
    await vi.waitFor(() => expect(submitCreditNote).toHaveBeenCalledTimes(1));
    const second = await submitCreditNoteThroughPlugins(cn.id, org());
    release.resolve({ ok: true, externalId: "MARK-2" });
    await first;

    expect(submitCreditNote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.creditNoteId, cn.id));
    expect(rows).toHaveLength(1);
  });

  it("two credit note sends queued on the document row make one call", async () => {
    provider(false);
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: `CN-${randomUUID().slice(0, 8)}`,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    const hold = holdRow(holder, "credit_note", cn.id);
    const holderPid = await hold.locked;

    const both = Promise.all([
      submitCreditNoteThroughPlugins(cn.id, org()),
      submitCreditNoteThroughPlugins(cn.id, org()),
    ]);
    let queued = 0;
    await vi.waitFor(async () => {
      queued = await waitingBehind(holder, holderPid);
      expect(queued >= 2 || submitCreditNote.mock.calls.length > 0).toBe(true);
    });
    hold.release();
    await hold.done;
    const [a, b] = await both;

    expect(queued).toBe(2);
    expect(submitCreditNote).toHaveBeenCalledTimes(1);
    expect([a[0].ok, b[0].ok].sort()).toEqual([false, true]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.creditNoteId, cn.id));
    expect(rows).toHaveLength(1);
  });
});
