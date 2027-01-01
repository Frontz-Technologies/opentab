import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { recordAutomaticPayment } from "@/lib/books";
import { listExceptions, listInbox, type ExceptionRow } from "@/lib/inbox";
import { groupRank } from "@/lib/inbox/group-exceptions";
import { createDocument } from "./books/writer-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";

// The Inbox pages in SQL. `listExceptions` reads the same rows whole, so it is
// the reference: its cards and records, ordered by group.

let teardown: () => Promise<void>;
let org: string;
let other: string;
/** Records with neither a document date nor a mail date. */
const undated = new Set<string>();

async function records(
  orgId: string,
  n: number,
  extra: (i: number) => Partial<typeof inboxItems.$inferInsert>,
) {
  return dbHolder.current
    .insert(inboxItems)
    .values(
      Array.from({ length: n }, (_, i) => ({
        orgId,
        direction: "purchase" as const,
        source: "mydata_received" as const,
        kind: "bill" as const,
        externalRef: `R-${crypto.randomUUID()}`,
        ...extra(i),
      })),
    )
    .returning({ id: inboxItems.id });
}

/** One statement, so every card of a batch has the same `created_at`. */
const cards = (rows: (typeof documentFlags.$inferInsert)[]) =>
  dbHolder.current.insert(documentFlags).values(rows);

async function seed(orgId: string) {
  const db = dbHolder.current;
  const kinds = Object.values(DOCUMENT_FLAG_KIND);
  for (const batch of [0, 1]) {
    const flagged = await records(orgId, 3 * kinds.length, () => ({}));
    await cards(
      flagged.map((r, i) => ({
        orgId,
        kind: kinds[i % kinds.length],
        inboxItemId: r.id,
        detailJson: { reason: `batch ${batch}`, documentAmount: "1.00" },
      })),
    );
  }
  const bill = await createDocument(db, orgId, "bill", {});
  const paid = await recordAutomaticPayment(db, {
    orgId,
    documentId: bill,
    paid: { origin: "file", proof: "PAID", today: "2099-01-01" },
  });
  await cards([
    { orgId, kind: "suggested_match", documentId: bill },
    // One doubt whose payment stands, one whose payment is none of the bill's.
    {
      orgId,
      kind: "payment_doubted",
      documentId: bill,
      detailJson: { quote: "PAID", paymentId: paid!.paymentId },
    },
    {
      orgId,
      kind: "payment_doubted",
      documentId: bill,
      detailJson: { paymentId: crypto.randomUUID() },
    },
    { orgId, kind: "source_review", documentId: bill, status: "resolved" },
  ]);
  // The same days over and over, by document date and by mail date.
  await records(orgId, 30, (i) => ({ issueDate: `2031-0${1 + (i % 3)}-15` }));
  await records(orgId, 12, (i) => ({
    rawPayloadJson: { mail: { date: `2031-0${1 + (i % 3)}-15` } },
  }));
  for (const r of await records(orgId, 8, () => ({}))) undated.add(r.id);
  await records(orgId, 3, () => ({ status: INBOX_ITEM_STATUS.IGNORED }));
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  org = await seedOrg(ctx.db, "paging-a", "GR");
  other = await seedOrg(ctx.db, "paging-b", "GR");
  await seed(org);
  await seed(other);
});
afterAll(async () => teardown());

/** Every card and record, ordered by group; a stable sort keeps the rest. */
async function whole(): Promise<ExceptionRow[]> {
  const all = await listExceptions(org, {}, dbHolder.current);
  return all
    .filter(
      (r) => r.kind === "open_flag" || r.kind === "unprocessed_source_record",
    )
    .sort((a, b) => groupRank(a) - groupRank(b));
}

const page = (n: number, period?: { from?: string; to?: string }) =>
  listInbox(org, { period, page: n }, dbHolder.current);

describe("a page of the Inbox", () => {
  it.each([
    ["no period", undefined],
    ["from", { from: "2031-02-01" }],
    ["to", { to: "2031-02-28" }],
    ["one day", { from: "2031-02-15", to: "2031-02-15" }],
    ["a period with no record", { from: "2040-01-01" }],
  ] as [string, { from?: string; to?: string } | undefined][])(
    "is a slice of the whole list, %s",
    async (_name, period) => {
      const expected = (await whole()).filter(
        (r) =>
          r.kind === "open_flag" ||
          undated.has(r.inboxItemId!) ||
          ((!period?.from || r.date! >= period.from) &&
            (!period?.to || r.date! <= period.to)),
      );
      const last = Math.ceil(expected.length / 25);
      expect(last).toBeGreaterThan(1);
      for (let n = 1; n <= last; n++) {
        expect(await page(n, period)).toEqual({
          rows: expected.slice((n - 1) * 25, n * 25),
          total: expected.length,
          page: n,
        });
      }
      // Past the end: the last page.
      expect(await page(last + 3, period)).toEqual(await page(last, period));
    },
  );

  it("holds every card kind a person is asked about", async () => {
    const shown = new Set((await whole()).map((r) => r.flagKind));
    for (const kind of Object.values(DOCUMENT_FLAG_KIND)) {
      expect(shown.has(kind)).toBe(kind !== "vat_zero_confirmed");
    }
  });

  it("is empty, on page 1, for a company with nothing to do", async () => {
    const idle = await seedOrg(dbHolder.current, "paging-c", "GR");
    expect(await listInbox(idle, { page: 4 }, dbHolder.current)).toEqual({
      rows: [],
      total: 0,
      page: 1,
    });
  });
});
