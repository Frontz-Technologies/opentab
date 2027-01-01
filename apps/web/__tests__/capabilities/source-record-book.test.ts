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

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { eq, sql } from "drizzle-orm";
import {
  auditEvents,
  documentLines,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { testOrg } from "@opentab/db/test-utils";
import { contextForJob, execute } from "@/lib/capabilities";
import { ingestSourceRecord } from "@/lib/inbox";
import { QUEUE } from "@/lib/jobs";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";
import { sourceRecord } from "../helpers/documents-fixtures";
import { invoice } from "../helpers/mydata-sync-fixtures";
import { emptyCounts } from "@/lib/country/providers/gr/integrations/mydata/inbound/counts";
import { emptyCursor } from "@/lib/country/providers/gr/integrations/mydata/inbound/cursor";
import {
  dispatchInvoice,
  type RecordContext,
} from "@/lib/country/providers/gr/integrations/mydata/inbound/record-dispatch";
import { completeUnfinished } from "@/lib/country/providers/gr/integrations/mydata/inbound/repair";
import { records } from "../helpers/sync";

const OTHER = randomUUID();
const NAME = "book_source_record";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .insert(organisations)
    .values(testOrg({ id: OTHER, name: "Other", slug: "other" }));
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.execute(sql`delete from audit_event`);
});

const rows = () => db.select().from(auditEvents);
const job = (orgId = ORG) =>
  contextForJob(orgId, QUEUE.PROCESS_SOURCE_RECORD, db);

/** A record stored and not booked yet. */
async function stored() {
  const ref = randomUUID();
  const out = await ingestSourceRecord(
    ORG,
    sourceRecord({ externalRef: ref, documentNumber: ref.slice(0, 8) }),
    {},
    async () => null,
  );
  return { inboxItemId: out.inboxItemId };
}

describe(NAME, () => {
  it("writes one audit row with the bill and the record, and none on a repeat", async () => {
    const input = await stored();
    const first = await execute(NAME, input, await job());
    expect(first).toMatchObject({ ok: true, data: { kind: "created" } });
    const data = first.ok ? (first.data as { expenseId: string }) : null;

    const again = await execute(NAME, input, await job());
    expect(again).toMatchObject({ ok: true, data: { kind: "unchanged" } });

    expect(await rows()).toMatchObject([
      {
        capability: NAME,
        entity: "bill",
        entityId: data!.expenseId,
        causeInboxItemId: input.inboxItemId,
        causeJob: QUEUE.PROCESS_SOURCE_RECORD,
        outcome: "ok",
      },
    ]);
  });

  it.each(["web", "agent", "mcp"] as const)(
    "is unavailable on %s",
    async (channel) => {
      const input = await stored();
      const res = await execute(NAME, input, ctxFor(db, { channel }));
      expect(res).toMatchObject({ ok: false, error: { code: "unavailable" } });
    },
  );

  it("does not find another organisation's record", async () => {
    const input = await stored();
    const res = await execute(NAME, input, await job(OTHER));
    expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

/** A sync of one organisation; `books` off stands for a run that stored and did not book. */
const syncOf = (orgId: string, books = true): RecordContext => ({
  orgId,
  direction: "received",
  startDate: "2026-01-01",
  dryRun: false,
  counts: emptyCounts(),
  records: books
    ? records(orgId)
    : { book: async () => ({ kind: "unchanged" }) },
});

const billsOf = async (orgId: string) => {
  const found = await db
    .select()
    .from(documents)
    .where(eq(documents.orgId, orgId));
  return Promise.all(
    found.map(async (d) => ({
      kind: d.kind,
      status: d.status,
      number: d.number,
      issueDate: d.issueDate,
      currencyCode: d.currencyCode,
      vatTotal: d.vatTotal,
      payableTotal: d.payableTotal,
      lines: (
        await db
          .select()
          .from(documentLines)
          .where(eq(documentLines.documentId, d.id))
      ).map((l) => [l.name, l.quantity, l.unitPrice]),
    })),
  );
};

describe("the live sync and the repair", () => {
  it("book the same bill from the same stored record", async () => {
    const [live, later] = [randomUUID(), randomUUID()];
    for (const id of [live, later]) {
      await db
        .insert(organisations)
        .values(testOrg({ id, name: id, slug: id, countryCode: "GR" }));
    }
    const record = invoice("400000000000001");

    await dispatchInvoice(syncOf(live), record);
    await dispatchInvoice(syncOf(later, false), record);
    expect(await billsOf(later)).toEqual([]);
    await completeUnfinished(
      records(later),
      later,
      emptyCursor("2026-01-01", "production", "test"),
      emptyCounts(),
    );

    const booked = await billsOf(live);
    expect(booked).toHaveLength(1);
    expect(await billsOf(later)).toEqual(booked);
  });
});
