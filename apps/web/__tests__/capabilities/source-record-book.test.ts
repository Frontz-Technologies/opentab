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
// `held`: another write has the turn. `refuse`: the booking writes, then refuses.
const { state } = vi.hoisted(() => ({
  state: { held: false, refuse: false, fail: undefined as Error | undefined },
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
vi.mock("@/lib/inbox", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox")>();
  const schema = await import("@opentab/db/schema");
  const { eq } = await import("drizzle-orm");
  return {
    ...real,
    settleInTurn: async (...args: Parameters<typeof real.settleInTurn>) => {
      if (!state.refuse) return real.settleInTurn(...args);
      const [tx, , id, , optionsFor] = args;
      const [row] = await tx
        .update(schema.inboxItems)
        .set({ counterpartyName: "Half written" })
        .where(eq(schema.inboxItems.id, id))
        .returning();
      optionsFor(row!);
      throw state.fail ?? new real.BuildError("period_closed");
    },
  };
});

import { eq, sql } from "drizzle-orm";
import {
  auditEvents,
  documentLines,
  documents,
  inboxItems,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { testOrg } from "@opentab/db/test-utils";
import { contextForJob, execute } from "@/lib/capabilities";
import { SOURCE_REVIEW_REASON } from "@/lib/inbox/types";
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
import { failedQuery, VALUE } from "../helpers/query-error-fixtures";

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
  state.held = false;
  state.refuse = false;
  state.fail = undefined;
});

const rows = () => db.select().from(auditEvents);
const job = (orgId = ORG) =>
  contextForJob(orgId, QUEUE.PROCESS_SOURCE_RECORD, db);

/** A record stored and not booked yet. */
async function stored(
  over: Parameters<typeof sourceRecord>[0] = {},
  options: Parameters<typeof ingestSourceRecord>[2] = {},
) {
  const ref = randomUUID();
  const out = await ingestSourceRecord(
    ORG,
    sourceRecord({
      externalRef: ref,
      documentNumber: ref.slice(0, 8),
      ...over,
    }),
    options,
    { book: async () => null, correct: async () => null },
  );
  return { inboxItemId: out.inboxItemId };
}

describe(NAME, () => {
  it("writes one audit row with the bill and the record, and none on a repeat", async () => {
    const input = await stored();
    const first = await execute(NAME, input, await job());
    expect(first).toMatchObject({ ok: true, data: { kind: "created" } });
    const data = first.ok ? (first.data as { documentId: string }) : null;

    const again = await execute(NAME, input, await job());
    expect(again).toMatchObject({ ok: true, data: { kind: "unchanged" } });

    expect(await rows()).toMatchObject([
      {
        capability: NAME,
        entity: "bill",
        entityId: data!.documentId,
        causeInboxItemId: input.inboxItemId,
        causeJob: QUEUE.PROCESS_SOURCE_RECORD,
        outcome: "ok",
      },
    ]);
  });

  const rowOf = async (id: string) =>
    (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0]!;

  it("answers a refusal, undoes its writes, notes it and writes no audit row", async () => {
    const input = await stored();
    state.refuse = true;
    expect(await execute(NAME, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "refused", code: "period_closed" },
    });
    expect(await rowOf(input.inboxItemId)).toMatchObject({
      counterpartyName: "Supplier SA",
      buildFailure: "period_closed",
      toBeSettled: true,
    });
    expect(await rows()).toEqual([]);
  });

  it("answers busy while another write holds the turn, with no audit row", async () => {
    const input = await stored();
    state.held = true;
    expect(await execute(NAME, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "busy" },
    });
    expect(await rows()).toEqual([]);
  });

  it("answers flagged for a record that asks a person, with the record as the audit row", async () => {
    const input = await stored({
      reviewReason: SOURCE_REVIEW_REASON.TOTALS_DIFFER,
    });
    expect(await execute(NAME, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "flagged" },
    });
    expect(await rows()).toMatchObject([
      { entity: "source_record", entityId: input.inboxItemId },
    ]);
  });

  it("answers ignored for a cancelled record that matches nothing", async () => {
    const record = invoice("400000000000002");
    const input = await stored({
      externalRef: record.mark,
      rawPayload: { ...record, cancelledByMark: "500000000000002" },
    });
    expect(await execute(NAME, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "ignored" },
    });
  });

  it("answers refused for a purchase the books will not take", async () => {
    const input = await stored({
      counterpartyName: null,
      counterpartyTaxId: null,
    });
    expect(await execute(NAME, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "refused", code: "supplier_required" },
    });
    expect(await rowOf(input.inboxItemId)).toMatchObject({
      buildFailure: "supplier_required",
      toBeSettled: true,
    });
    expect(await rows()).toEqual([]);
  });

  const CORRECT = "apply_source_correction";
  const reread = (externalRef: string, amount: string) => {
    const { file: _, ...record } = sourceRecord({
      externalRef,
      amount,
      documentNumber: externalRef.slice(0, 8),
    });
    return record;
  };

  it("stores and books a re-read record once, with one audit row", async () => {
    const { inboxItemId } = await stored({}, { manualOnly: true });
    const { externalRef } = await rowOf(inboxItemId);
    const input = {
      inboxItemId,
      record: reread(externalRef!, "248.00"),
      manualOnly: false,
    };
    expect(await execute(CORRECT, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "created" },
    });
    expect(await execute(CORRECT, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "unchanged" },
    });
    expect(await rows()).toHaveLength(1);
  });

  it("logs a failed booking by its query, without values", async () => {
    const { inboxItemId } = await stored({}, { manualOnly: true });
    const record = reread((await rowOf(inboxItemId)).externalRef!, "248.00");
    state.refuse = true;
    state.fail = failedQuery("document");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await execute(
      CORRECT,
      { inboxItemId, record, manualOnly: false },
      await job(),
    );
    const out = warn.mock.calls.join("\n");
    warn.mockRestore();
    expect(out).toContain("Failed query (select document 22P02)");
    expect(out).not.toContain(VALUE);
  });

  it.each([
    ["sale", "purchase", "created"],
    ["purchase", "sale", "unmatched"],
  ] as const)(
    "settles a record whose direction turns from %s to %s",
    async (from, to, kind) => {
      const { inboxItemId } = await stored(
        { source: "mydata_transmitted", direction: from },
        { manualOnly: true },
      );
      const record = {
        ...reread((await rowOf(inboxItemId)).externalRef!, "611.00"),
        source: "mydata_transmitted" as const,
        direction: to,
      };
      const input = { inboxItemId, record, manualOnly: to === "sale" };
      expect(await execute(CORRECT, input, await job())).toMatchObject({
        ok: true,
        data: { kind },
      });
    },
  );

  it("answers refused for a correction the books will not take, and keeps the read", async () => {
    const { inboxItemId } = await stored({}, { manualOnly: true });
    const record = {
      ...reread((await rowOf(inboxItemId)).externalRef!, "733.00"),
      counterpartyName: null,
      counterpartyTaxId: null,
    };
    const input = { inboxItemId, record, manualOnly: false };
    expect(await execute(CORRECT, input, await job())).toMatchObject({
      ok: true,
      data: { kind: "refused", code: "supplier_required" },
    });
    expect(await rowOf(inboxItemId)).toMatchObject({
      amount: "733.00",
      toBeSettled: true,
    });
  });

  it("stores nothing of a re-read record while another write holds the turn", async () => {
    const { inboxItemId } = await stored({}, { manualOnly: true });
    const before = await rowOf(inboxItemId);
    state.held = true;
    const record = reread(before.externalRef!, "248.00");
    expect(
      await execute(CORRECT, { inboxItemId, record }, await job()),
    ).toMatchObject({ ok: true, data: { kind: "busy" } });
    expect(await rowOf(inboxItemId)).toEqual(before);
    expect(await rows()).toEqual([]);
  });

  it.each(["web", "agent", "mcp"] as const)(
    "is unavailable on %s",
    async (channel) => {
      const input = await stored();
      const res = await execute(NAME, input, ctxFor(db, { channel }));
      expect(res).toMatchObject({ ok: false, error: { code: "unavailable" } });
    },
  );

  it("corrects no record of another organisation", async () => {
    const { inboxItemId } = await stored({});
    const record = sourceRecord({ amount: "733.00" });
    const res = await execute(
      "apply_source_correction",
      { inboxItemId, record },
      await job(OTHER),
    );
    expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("cancels no record of another organisation, and audits no repeat", async () => {
    const input = await stored();
    await execute(NAME, input, await job());
    const cancel = "apply_source_cancellation";
    const other = await execute(cancel, input, await job(OTHER));
    expect(other).toMatchObject({ ok: false, error: { code: "not_found" } });
    const audited = (await rows()).length;
    const idle = await execute(cancel, input, await job());
    expect(idle).toMatchObject({ ok: true, data: { kind: "unchanged" } });
    expect(await rows()).toHaveLength(audited);
  });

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
  tried: new Set(),
  records: books
    ? records(orgId)
    : {
        ...records(orgId),
        book: async () => ({ kind: "unchanged" }),
        correct: async () => ({ kind: "unchanged" }),
        cancel: async () => ({ kind: "unchanged" }),
      },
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
