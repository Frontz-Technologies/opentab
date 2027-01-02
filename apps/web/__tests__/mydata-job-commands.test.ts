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
import { createTestDb } from "@opentab/db/test-utils";
import {
  auditEvents,
  contacts,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  documents,
  inboxItems,
  organisations,
} from "@opentab/db/schema";
import { numberColumns } from "@/lib/books";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
const state = vi.hoisted(() => ({ held: false }));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (state.held) throw new real.OrgLockTimeoutError();
      return real.takeOrgTurn(...args);
    },
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { toSourceRecord } = await import(`${base}/mapper`);
const { linkStoredCredits } = await import(`${base}/credit-links`);
const { records } = await import("./helpers/sync");
const { linkWaitingCredits } = await import(`${base}/repair`);
const { resolveFlag } = await import("@/lib/inbox");
const { ingestSourceRecord } = await import("@/lib/inbox");
const { contextForJob, execute } = await import("@/lib/capabilities");
const { QUEUE } = await import("@/lib/jobs");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const MARK = "400000000000040";
const QR = "https://example.test/qr/40";
/** What the authority returns for our own A 40, 124.00 on 2026-03-10, as OpenTab sends it. */
const record = (spec: InvoiceSpec = {}) => ({
  ...invoice(MARK, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: "A 40",
    series: "A",
    ...spec,
  }),
  qrCodeUrl: QR,
});
type Own = {
  kind?: "invoice" | "credit_note";
  number?: string;
  total?: string;
  org?: string;
  taxId?: string | null;
};
/** An invoice OpenTab issued: A 40, 124.00, 2026-03-10. */
async function own(o: Own = {}) {
  const org = o.org ?? orgId;
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Client SA" })
    .returning();
  const total = o.total ?? "124.00";
  const [doc] = await db()
    .insert(documents)
    .values({
      orgId: org,
      kind: o.kind ?? "invoice",
      direction: "sale",
      typeCode: o.kind === "credit_note" ? "381" : "380",
      ...(o.kind === "credit_note" ? { reason: "return" } : {}),
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      ...numberColumns(o.number ?? "A 40"),
      contactId: contact.id,
      counterpartyName: "Client SA",
      counterpartyTaxId: o.taxId === undefined ? "987654321" : o.taxId,
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: total,
      payableTotal: total,
    })
    .returning();
  return doc;
}
const attempt = (
  documentId: string,
  over: Partial<typeof submissions.$inferInsert> = {},
  org = orgId,
) =>
  db()
    .insert(submissions)
    .values({
      orgId: org,
      countryCode: "GR",
      kind: "mydata",
      documentId,
      status: STATUS.STATED,
      externalId: MARK,
      attemptCount: 1,
      ...over,
    })
    .returning();
const subs = () =>
  db().select().from(submissions).where(eq(submissions.orgId, orgId));
const flags = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const audit = () =>
  db().select().from(auditEvents).where(eq(auditEvents.orgId, orgId));

/** A stored source row, with nothing written by the commands. */
const storedInboxItem = async (spec: InvoiceSpec = {}, manualOnly = true) => {
  const { inboxItemId } = await ingestSourceRecord(
    orgId,
    toSourceRecord(record(spec), "transmitted"),
    { manualOnly },
    { book: async () => null, correct: async () => null },
  );
  return inboxItemId;
};
const run = async (
  name: Parameters<typeof execute>[0],
  input: Record<string, unknown>,
) =>
  execute(
    name,
    input,
    await contextForJob(orgId, QUEUE.INTEGRATION_SYNC, db()),
  );

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  state.held = false;
  orgId = await seedOrg(db(), `job-commands-${++slug}`);
  await db()
    .update(organisations)
    .set({ taxId: "123456789" })
    .where(eq(organisations.id, orgId));
});

describe("confirm_sent_document", () => {
  it("1: confirms the stated document once, and a repeat changes nothing", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem();
    const input = { inboxItemId, documentId: doc.id };

    expect(await run("confirm_sent_document", input)).toMatchObject({
      ok: true,
      data: {
        kind: "confirmed",
        documentId: doc.id,
        documentKind: "invoice",
      },
    });
    expect((await subs())[0]).toMatchObject({ status: STATUS.CONFIRMED });
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row).toMatchObject({ documentId: doc.id, toBeSettled: false });
    expect(await audit()).toMatchObject([
      {
        capability: "confirm_sent_document",
        entity: "invoice",
        entityId: doc.id,
        causeInboxItemId: inboxItemId,
        causeJob: QUEUE.INTEGRATION_SYNC,
        outcome: "ok",
      },
    ]);

    expect(await run("confirm_sent_document", input)).toMatchObject({
      ok: true,
      data: { kind: "unchanged" },
    });
    expect(await audit()).toHaveLength(1);
  });

  it("2: a total that differs: a card, the attempt stays stated", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem({
      lines: [{ net: "200.00", vat: "48.00", cat: "1" }],
    });
    const input = { inboxItemId, documentId: doc.id };

    expect(await run("confirm_sent_document", input)).toMatchObject({
      ok: true,
      data: { kind: "differs" },
    });
    expect(await flags()).toMatchObject([
      { kind: "number_conflict", documentId: doc.id },
    ]);
    expect(await audit()).toHaveLength(1);

    expect(await run("confirm_sent_document", input)).toMatchObject({
      ok: true,
      data: { kind: "unchanged" },
    });
    expect(await flags()).toHaveLength(1);
    expect(await audit()).toHaveLength(1);
  });

  it("3: another attempt holds the turn: busy, nothing written", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem();
    state.held = true;

    expect(
      await run("confirm_sent_document", { inboxItemId, documentId: doc.id }),
    ).toMatchObject({ ok: true, data: { kind: "busy" } });
    expect((await subs())[0]).toMatchObject({ status: STATUS.STATED });
    expect(
      (await audit()).filter((a) => a.capability === "confirm_sent_document"),
    ).toHaveLength(0);
  });

  it("4: another organisation cannot use these ids", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem();
    const other = await seedOrg(db(), `job-commands-other-${++slug}`);

    const res = await execute(
      "confirm_sent_document",
      { inboxItemId, documentId: doc.id },
      await contextForJob(other, QUEUE.INTEGRATION_SYNC, db()),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("not_found");
  });
});

const row = async () =>
  (await db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId)))[0];
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));

describe("confirm_sent_document on a cancelled record", () => {
  const cancelled = { cancelledByMark: "500000000000001" };

  it("settles the attempt of a void document as cancelled", async () => {
    const doc = await own();
    await db().update(documents).set({ status: "void" });
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem(cancelled);

    expect(
      await run("confirm_sent_document", { inboxItemId, documentId: doc.id }),
    ).toMatchObject({ ok: true, data: { kind: "settled_cancelled" } });
    expect((await subs())[0]).toMatchObject({ status: STATUS.CANCELLED });
  });

  it("raises a card for a live document and leaves the attempt", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem(cancelled);

    expect(
      await run("confirm_sent_document", { inboxItemId, documentId: doc.id }),
    ).toMatchObject({ ok: true, data: { kind: "cancelled" } });
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
    expect((await subs())[0]).toMatchObject({ status: STATUS.STATED });
  });

  it("leaves a record we did not transmit alone", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem();
    await db()
      .update(inboxItems)
      .set({ source: "mydata_received" })
      .where(eq(inboxItems.id, inboxItemId));

    expect(
      await run("confirm_sent_document", { inboxItemId, documentId: doc.id }),
    ).toMatchObject({ ok: true, data: { kind: "unchanged" } });
    expect((await subs())[0]).toMatchObject({ status: STATUS.STATED });
  });
});

describe("book_source_record on our own sent copy", () => {
  // With no confirm before it, as a repair or a run that died books the row.
  it.each([
    ["invoice", "1.1", "invoiceId"],
    ["credit_note", "5.1", "creditNoteId"],
  ] as const)(
    "answers a stated %s and links it, with no card and no draft",
    async (kind, type, key) => {
      const doc = await own({ kind, taxId: null });
      await attempt(doc.id);
      const inboxItemId = await storedInboxItem({ type }, false);

      expect(await run("book_source_record", { inboxItemId })).toMatchObject({
        ok: true,
        data: { kind: "linked", [key]: doc.id },
      });
      expect((await subs())[0]).toMatchObject({ status: STATUS.CONFIRMED });
      expect(await row()).toMatchObject({ documentId: doc.id });
      expect(await flags()).toHaveLength(0);
      expect(await docs()).toHaveLength(1);

      // Our own credit note was linked when it was made: no second link.
      expect(await run("link_source_credit", { inboxItemId })).toMatchObject({
        ok: true,
        data: { kind: "unchanged" },
      });
    },
  );

  it("links no second time the credit note we made ourselves", async () => {
    const parent = await own({ number: "A 39" });
    await attempt(parent.id, {
      status: STATUS.CONFIRMED,
      externalId: "400000000000039",
    });
    const doc = await own({ kind: "credit_note" });
    await db()
      .update(documents)
      .set({ contactId: parent.contactId })
      .where(eq(documents.id, doc.id));
    await attempt(doc.id, { status: STATUS.CONFIRMED });
    const inboxItemId = await storedInboxItem(
      { type: "5.1", correlated: ["400000000000039"] },
      false,
    );
    await run("book_source_record", { inboxItemId });

    const linkCredit = vi.fn(records(orgId).linkCredit);
    await linkStoredCredits(orgId, { ...records(orgId), linkCredit });
    expect(linkCredit).not.toHaveBeenCalled();
    expect(await run("link_source_credit", { inboxItemId })).toMatchObject({
      ok: true,
      data: { kind: "unchanged" },
    });
  });

  it("never drafts a record that carries our MARK and differs", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem(
      { aa: "A 99", date: "2026-03-20" },
      false,
    );

    expect(await run("book_source_record", { inboxItemId })).toMatchObject({
      ok: true,
      data: { kind: "unmatched" },
    });
    expect(await docs()).toHaveLength(1);
  });
});

describe("link_source_credit", () => {
  it("is busy while another write holds the turn", async () => {
    const inboxItemId = await storedInboxItem();
    state.held = true;

    expect(await run("link_source_credit", { inboxItemId })).toMatchObject({
      ok: true,
      data: { kind: "busy" },
    });
  });

  it("does not find another organisation's record", async () => {
    const inboxItemId = await storedInboxItem();
    const other = await seedOrg(db(), `job-commands-other-${++slug}`);

    const res = await execute(
      "link_source_credit",
      { inboxItemId },
      await contextForJob(other, QUEUE.INTEGRATION_SYNC, db()),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("not_found");
  });
});

describe("the card of a copy that differs", () => {
  const other = { lines: [{ net: "200.00", vat: "48.00", cat: "1" }] };

  it("can be dismissed, and later runs bring nothing back", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem(other);
    const input = { inboxItemId, documentId: doc.id };
    await run("confirm_sent_document", input);
    const [card] = await flags();

    expect(await resolveFlag(db(), orgId, card.id, "dismiss")).toMatchObject({
      kind: "dismissed",
    });
    const audits = await audit();

    for (const _ of [1, 2]) {
      await linkWaitingCredits(orgId, records(orgId));
    }
    expect(await flags()).toMatchObject([{ status: "dismissed" }]);
    expect(await audit()).toHaveLength(audits.length);
  });

  it("is closed when the copy is confirmed after all", async () => {
    const doc = await own();
    await attempt(doc.id);
    const inboxItemId = await storedInboxItem(other);
    const input = { inboxItemId, documentId: doc.id };
    await run("confirm_sent_document", input);

    await db()
      .update(documents)
      .set({
        lineNetTotal: "200.00",
        taxExclusiveTotal: "200.00",
        vatTotal: "48.00",
        taxInclusiveTotal: "248.00",
        payableTotal: "248.00",
      })
      .where(eq(documents.id, doc.id));
    expect(await run("confirm_sent_document", input)).toMatchObject({
      ok: true,
      data: { kind: "confirmed" },
    });
    expect(await flags()).toMatchObject([{ status: "resolved" }]);
  });
});

describe("confirm_sent_document with a foreign document", () => {
  it("answers unchanged for another organisation's document id", async () => {
    const other = await seedOrg(db(), `job-commands-foreign-${++slug}`);
    const theirs = await own({ org: other });
    await attempt(theirs.id, {}, other);
    const inboxItemId = await storedInboxItem();

    expect(
      await run("confirm_sent_document", {
        inboxItemId,
        documentId: theirs.id,
      }),
    ).toMatchObject({ ok: true, data: { kind: "unchanged" } });
  });
});
