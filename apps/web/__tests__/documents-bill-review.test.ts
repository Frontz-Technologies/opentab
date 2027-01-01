import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
} from "@opentab/db/test-utils";
import {
  activities,
  contacts,
  documentFlags,
  documentLinks,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
  payments,
  users,
} from "@opentab/db/schema";
import { createDocument as rawDocument } from "./books/writer-fixtures";
import { seedOrg, seedFile } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { fill, fillOfLines, mail, sync } from "./helpers/bill-engine-fixtures";

const { dbHolder, onMatching } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  onMatching: { run: null as null | ((tx: Db) => Promise<void>) },
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 0.92 })),
}));
// PGlite has one connection, so a test cannot hold the turn and answer next to
// it: the answer is stopped where it asks for the turn.
const { turn } = vi.hoisted(() => ({
  turn: { wait: null as null | (() => Promise<void>) },
}));
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    withOrgLock: serialReentrantLock(),
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      await turn.wait?.();
      return real.takeOrgTurn(...args);
    },
  };
});
// Lets a test act between the check of an inbox item and its write.
vi.mock("@/lib/inbox/reconcile", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/reconcile")>();
  return {
    ...real,
    reconcileDocument: async (
      ...args: Parameters<typeof real.reconcileDocument>
    ) => {
      const run = onMatching.run;
      onMatching.run = null;
      // On the connection of the check: PGlite has only one.
      await run?.(args[0]);
      return real.reconcileDocument(...args);
    },
  };
});

import type { Db } from "@opentab/db";
import { applyTransition, createDocument, recordPayment } from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import {
  ingestSourceRecord,
  prepareBillOfRow,
  type AfterLink,
  type SourceRecordInput,
} from "@/lib/inbox";
import { saveBillForInboxItem } from "@/lib/inbox/bill-inbox";
import { mergeSuggestedBills } from "@/lib/inbox/bill-merge";
import { refreshStoredRow } from "@/lib/inbox/refresh-stored-row";
import { claimAndFill } from "@/lib/inbox/claim";
import { createBillFromRecord, resolveFlag } from "./helpers/inbox-writers";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => {
  await teardown();
});

const ingest = (
  orgId: string,
  record: SourceRecordInput,
  options: Parameters<typeof ingestSourceRecord>[2] = {},
) =>
  ingestSourceRecord(orgId, record, {
    prepare: prepareBillOfRow,
    ...options,
  });

const billsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));
const billOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];
const rowsOf = (orgId: string) =>
  db.select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const flagsOf = (orgId: string) =>
  db.select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const livePaid = async (orgId: string) =>
  (await db.select().from(payments).where(eq(payments.orgId, orgId))).filter(
    (p) => !p.voidedAt,
  );

async function booked(slug: string, record = mail()) {
  const org = await seedOrg(db, slug);
  expect((await ingest(org, record)).kind).toBe("created");
  const [bill] = await billsOf(org);
  return { org, bill };
}

const person = async (org: string) => {
  const [user] = await db
    .insert(users)
    .values({ id: `r-${org}`, name: "Person", email: `r-${org}@example.com` })
    .returning();
  return user.id;
};

/** A person's edit, as the capability records it. */
const edited = async (
  org: string,
  billId: string,
  payload: Record<string, unknown>,
) => {
  await db.insert(activities).values({
    orgId: org,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: billId,
    userId: await person(org),
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    payload,
  });
};

/** Runs as the application's role inside the organisation. */
async function asApp<T>(org: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  await db.$client.query("select set_config('app.org_id', $1, false)", [org]);
  await asRole(db, "opentab_app");
  try {
    return await fn(db as unknown as Db);
  } finally {
    await resetRole(db);
  }
}

/** The tax record of 1,000.00 + 240.00 with 200.00 withheld. */
const withheld = () =>
  sync({
    amount: "1240.00",
    bookedVat: "240.00",
    withheldAmount: "200.00",
  });
const fill1240 = fillOfLines("1000.00", "240.00");

const shownFor = (total: string, record: string, vat: string) => ({
  expenseTotal: total,
  expenseVat: "0.00",
  recordTotal: record,
  recordVat: vat,
});

describe("withheld tax of a tax record", () => {
  async function card(slug: string) {
    const { org, bill } = await booked(slug, mail({ amount: "1040.00" }));
    // The provider of another amount raises the card; the record then links.
    const out = await ingest(org, withheld(), { afterLink: fill1240 });
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    return { org, bill, flag };
  }

  it('"use the source" keeps what is owed at 1,040.00', async () => {
    const { org, bill, flag } = await card("rv-wh-source");

    expect(
      await resolveFlag(org, flag.id, "use_source", fill1240, {
        userId: await person(org),
        expected: shownFor("1040.00", "1240.00", "240.00"),
      }),
    ).toEqual({ kind: "resolved" });

    expect(await billOf(bill.id)).toMatchObject({
      lineNetTotal: "1000.00",
      vatTotal: "240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
    });
    expect(await livePaid(org)).toHaveLength(0);
  });

  it("a record booked by itself owes 1,040.00", async () => {
    const org = await seedOrg(db, "rv-wh-new");
    const out = await ingest(org, withheld(), { afterLink: fill1240 });

    expect(out.kind).toBe("created");
    expect((await billsOf(org))[0]).toMatchObject({
      vatTotal: "240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
    });
  });

  it("asks when the withheld tax goes from 200.00 to nothing", async () => {
    const { org, bill, flag } = await card("rv-wh-gone");
    await resolveFlag(org, flag.id, "use_source", fill1240, {
      userId: await person(org),
      expected: shownFor("1040.00", "1240.00", "240.00"),
    });
    const row = (await rowsOf(org)).find(
      (r) => r.source === "mydata_received",
    )!;

    const out = await refreshStoredRow(
      org,
      row.id,
      { ...withheld(), withheldAmount: "0.00" },
      { afterLink: fill1240 },
    );

    expect(out?.kind).toBe("flagged");
    expect((await billOf(bill.id)).payableTotal).toBe("1040.00");
    expect(
      (await flagsOf(org)).filter((f) => f.status === "open"),
    ).toMatchObject([
      {
        kind: "amount_mismatch",
        documentId: bill.id,
        detailJson: {
          differences: [
            { field: "owed", ours: "1040.00", theirs: "1240.00" },
            { field: "withheld", ours: "200.00", theirs: "0.00" },
          ],
        },
      },
    ]);
  });
});

/** An older mailed bill of 124.00 at no VAT and a newer synced one. */
async function pair(slug: string) {
  const { org, bill: older } = await booked(slug);
  await ingest(org, sync({ documentNumber: null }), { afterLink: fill });
  const newer = (await billsOf(org)).find((b) => b.id !== older.id)!;
  const [flag] = await flagsOf(org);
  expect(flag).toMatchObject({ kind: "suggested_match" });
  return { org, older, newer, flag };
}

/** An older mailed bill and one typed by hand, 100.00 + 24.00, with a card. */
async function typedPair(slug: string, over: { notes?: string } = {}) {
  const { org, bill: older } = await booked(slug);
  const { id } = await asApp(org, (tx) =>
    createDocument(tx, {
      orgId: org,
      kind: "bill",
      origin: "manual",
      counterpartyName: "Acme",
      number: "T-1",
      issueDate: "2026-12-14",
      dueDate: "2026-12-30",
      currencyCode: "EUR",
      ...over,
      content: {
        mode: "computed",
        lines: [
          {
            name: "Work",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
    }),
  );
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId: org,
      kind: "suggested_match",
      documentId: id,
      relatedDocumentId: older.id,
    })
    .returning();
  return { org, older, newerId: id, flag };
}

const merge = (org: string, flagId: string) =>
  resolveFlag(org, flagId, "same_document", fill);

describe('"same document" keeps the VAT', () => {
  it("fills an older bill whose category a person set", async () => {
    const { org, older, flag } = await pair("rv-m-category");
    await edited(org, older.id, { fields: ["categoryId"], lines: false });

    expect(await merge(org, flag.id)).toEqual({ kind: "resolved" });

    expect(await billOf(older.id)).toMatchObject({
      vatTotal: "24.00",
      payableTotal: "124.00",
    });
  });

  it("takes the lines of a newer bill typed by hand", async () => {
    const { org, older, newerId, flag } = await typedPair("rv-m-typed", {
      notes: "Paid at the desk",
    });

    expect(await merge(org, flag.id)).toEqual({ kind: "resolved" });

    expect(await billOf(older.id)).toMatchObject({
      lineNetTotal: "100.00",
      vatTotal: "24.00",
      payableTotal: "124.00",
      notes: "Paid at the desk",
      dueDate: "2026-12-30",
    });
    expect((await billOf(newerId)).status).toBe("void");
  });

  it("is refused when the older bill's lines were typed", async () => {
    const { org, older, newerId, flag } = await typedPair("rv-m-lines");
    await edited(org, older.id, { fields: [], lines: true });

    expect(await merge(org, flag.id)).toEqual({
      kind: "unsupported",
      reason: "merge_refused",
    });
    expect((await billOf(older.id)).vatTotal).toBe("0.00");
    expect((await billOf(newerId)).status).toBe("booked");
  });

  it("records the merge on both bills", async () => {
    const { org, older, newer, flag } = await pair("rv-m-history");
    await merge(org, flag.id);
    const on = async (id: string) =>
      db.select().from(activities).where(eq(activities.entityId, id));
    expect(await on(older.id)).toMatchObject([
      { payload: { action: "merged", lines: false } },
    ]);
    expect(await on(newer.id)).toMatchObject([
      { payload: { action: "merged", lines: false } },
    ]);
  });

  it("merges as the application's role", async () => {
    const { org, older, newerId, flag } = await typedPair("rv-m-role");
    const out = await asApp(org, (tx) =>
      mergeSuggestedBills(
        tx,
        org,
        { id: flag.id, documentId: newerId, relatedDocumentId: older.id },
        fill,
      ),
    );
    expect(out).toEqual({ kind: "resolved" });
    expect((await billOf(older.id)).vatTotal).toBe("24.00");
  });

  it('says "already settled" on the second click', async () => {
    const { org, flag } = await pair("rv-m-twice");
    await merge(org, flag.id);
    expect(await merge(org, flag.id)).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
  });
});

/** An older mailed bill at no VAT and a newer synced one that owes less. */
async function lessOwed(
  slug: string,
  amount: string,
  vat: string,
  lines: AfterLink,
) {
  const { org, bill: older } = await booked(slug, mail({ amount }));
  const record = sync({
    amount,
    bookedVat: vat,
    withheldAmount: "200.00",
    documentNumber: null,
  });
  await ingest(org, record, { afterLink: lines });
  const newer = (await billsOf(org)).find((b) => b.id !== older.id)!;
  const [flag] = await flagsOf(org);
  expect(flag).toMatchObject({ kind: "suggested_match" });
  return { org, older, newer, flag };
}

describe('"same document" on two bills that owe differently', () => {
  it("takes the withheld 200.00 of a newer bill at no VAT", async () => {
    const lines = fillOfLines("1000.00", "0.00", "0.00");
    const { org, older, newer, flag } = await lessOwed(
      "rv-owed-novat",
      "1000.00",
      "0.00",
      lines,
    );
    expect(newer).toMatchObject({ payableTotal: "800.00", vatTotal: "0.00" });

    expect(await resolveFlag(org, flag.id, "same_document", lines)).toEqual({
      kind: "resolved",
    });

    expect(await billOf(older.id)).toMatchObject({
      payableTotal: "800.00",
      withholdingTotal: "200.00",
    });
  });

  it("takes the VAT and the withheld tax of a newer bill of 1,240.00", async () => {
    const { org, older, flag } = await lessOwed(
      "rv-owed-vat",
      "1240.00",
      "240.00",
      fill1240,
    );

    expect(await resolveFlag(org, flag.id, "same_document", fill1240)).toEqual({
      kind: "resolved",
    });

    expect(await billOf(older.id)).toMatchObject({
      vatTotal: "240.00",
      payableTotal: "1040.00",
      withholdingTotal: "200.00",
    });
  });

  it("is refused when the supplier's papers state other totals", async () => {
    const { org, newerId, older, flag } = await typedPair("rv-owed-other");
    await db
      .update(documents)
      .set({
        lineNetTotal: "130.00",
        taxExclusiveTotal: "130.00",
        taxInclusiveTotal: "130.00",
        payableTotal: "130.00",
      })
      .where(eq(documents.id, older.id));

    expect(await merge(org, flag.id)).toEqual({
      kind: "unsupported",
      reason: "merge_refused",
    });
    expect((await billOf(newerId)).status).toBe("booked");
  });

  it("is refused for a supplier credit on another supplier's bill", async () => {
    const org = await seedOrg(db, "rv-owed-supplier");
    const contact = async (displayName: string) =>
      (
        await db
          .insert(contacts)
          .values({ orgId: org, displayName })
          .returning()
      )[0].id;
    const supplier = await contact("Acme");
    const other = await contact("Other");
    const target = await rawDocument(db, org, "bill", { contactId: other });
    const [keep, drop] = [
      await rawDocument(db, org, "supplier_credit", { contactId: supplier }),
      await rawDocument(db, org, "supplier_credit", { contactId: other }),
    ];
    await db.insert(documentLinks).values({
      orgId: org,
      fromDocumentId: drop,
      toDocumentId: target,
      type: "credits",
      amount: "50.00",
    });
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: "suggested_match",
        documentId: drop,
        relatedDocumentId: keep,
      })
      .returning();

    expect(
      await mergeSuggestedBills(db as unknown as Db, org, {
        id: flag.id,
        documentId: drop,
        relatedDocumentId: keep,
      }),
    ).toEqual({ kind: "unsupported", reason: "merge_refused" });
    expect((await billOf(drop)).status).toBe("booked");
  });
});

describe("a copy of a merged bill", () => {
  it("is linked to the bill that stayed, not ignored", async () => {
    const first = sync({ documentNumber: null, sourceUid: "UID-M1" });
    const { org, bill: older } = await booked("rv-copy");
    await ingest(org, first, { afterLink: fill });
    const [flag] = await flagsOf(org);
    await merge(org, flag.id);

    const out = await ingest(
      org,
      sync({ documentNumber: null, sourceUid: "UID-M1" }),
      { afterLink: fill },
    );

    expect(out).toMatchObject({ kind: "linked", expenseId: older.id });
    expect(await billsOf(org)).toHaveLength(2);
    expect((await rowsOf(org)).every((r) => r.documentId === older.id)).toBe(
      true,
    );
  });

  it("books nothing when a person voided the bill that stayed", async () => {
    const { org, bill: older } = await booked("rv-copy-void");
    await ingest(org, sync({ documentNumber: null, sourceUid: "UID-M2" }), {
      afterLink: fill,
    });
    const [flag] = await flagsOf(org);
    await merge(org, flag.id);
    await db.transaction((tx) =>
      applyTransition(tx, { orgId: org, documentId: older.id, action: "void" }),
    );

    const out = await ingest(
      org,
      sync({ documentNumber: null, sourceUid: "UID-M2" }),
      { afterLink: fill },
    );

    expect(out.kind).toBe("ignored");
    expect(await billsOf(org)).toHaveLength(2);
  });
});

describe("the order of locks", () => {
  /** The tables a transaction locked rows of, in order. */
  const lockedTables = async (run: (db: Db) => Promise<unknown>) => {
    const sent: string[] = [];
    type Query = (sql: string, ...rest: unknown[]) => unknown;
    const client = db.$client as unknown as {
      transaction: (cb: (tx: { query: Query }) => unknown) => Promise<unknown>;
    };
    const real = client.transaction.bind(client);
    const spy = vi.spyOn(client, "transaction").mockImplementation((cb) =>
      real((tx) => {
        const query = tx.query.bind(tx);
        tx.query = (sql, ...rest) => {
          sent.push(sql);
          return query(sql, ...rest);
        };
        return cb(tx);
      }),
    );
    await run(db as unknown as Db);
    spy.mockRestore();
    return sent
      .filter((sql) => /for update/i.test(sql))
      .map((sql) => /from "(\w+)"/.exec(sql)?.[1]);
  };

  it("takes a bill's payments before the bill in a claim with a fill", async () => {
    const { org, bill } = await booked("rv-order");
    await db.transaction((tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-12-14",
        amount: "124.00",
        currencyCode: "EUR",
        exchangeRate: null,
        allocations: [{ documentId: bill.id, amount: "124.00" }],
      }),
    );
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId: org,
        direction: "purchase",
        kind: "bill",
        source: "mydata_received",
        externalRef: "rv-order-mark",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-12-14",
        bookedVat: "24.00",
      })
      .returning();

    const tables = await lockedTables((base) =>
      base.transaction((tx) =>
        claimAndFill(tx, org, row, bill.id, "vat_number_amount", {
          afterLink: fill,
        }),
      ),
    );

    expect(tables.indexOf("payment")).toBeGreaterThanOrEqual(0);
    expect(tables.indexOf("payment")).toBeLessThan(tables.indexOf("document"));
  });
});

/** An unread mailed file waiting in the inbox. */
async function waitingFile(org: string) {
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId: org,
      direction: "purchase",
      kind: "bill",
      source: "mailbox",
      externalRef: `file-${org}`,
      fileId: (
        await seedFile(db, org, {
          sha256: "f".repeat(64),
          originalName: "a.pdf",
          storageKey: `rv/${org}.pdf`,
        })
      ).id,
    })
    .returning();
  return row;
}

const typed = (org: string) => ({
  attemptId: `attempt-${org}`,
  total: "124.00",
  document: {
    orgId: org,
    kind: "bill" as const,
    origin: "mailbox" as const,
    counterpartyName: "Other",
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    content: {
      mode: "computed" as const,
      lines: [
        {
          name: "Work",
          quantity: "1",
          unitPrice: "124.00",
          taxes: [{ taxType: "vat" as const, categoryCode: "Z", rate: "0" }],
        },
      ],
    },
  },
});

describe("a form and a card at once", () => {
  it("does not take an item another call linked meanwhile", async () => {
    const { org, bill } = await booked("rv-inbox", mail({ amount: "50.00" }));
    const row = await waitingFile(org);
    onMatching.run = async (tx) => {
      await tx
        .update(inboxItems)
        .set({
          documentId: bill.id,
          status: INBOX_ITEM_STATUS.MATCHED,
        })
        .where(eq(inboxItems.id, row.id));
    };

    const out = await saveBillForInboxItem(
      db as unknown as Db,
      org,
      row.id,
      typed(org),
    );

    expect(out).toEqual({ kind: "booked", id: bill.id, own: true });
    expect(await billsOf(org)).toHaveLength(1);
    const [after] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, row.id));
    expect(after.documentId).toBe(bill.id);
  });

  it("answers a card only in the organisation's turn", async () => {
    const { org, flag } = await pair("rv-turn");
    let release!: () => void;
    let asked!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const waiting = new Promise<void>((r) => (asked = r));
    turn.wait = () => {
      turn.wait = null;
      asked();
      return gate;
    };
    let done = false;
    const answering = merge(org, flag.id).then((r) => {
      done = true;
      return r;
    });
    await waiting;
    expect(done).toBe(false);
    release();
    expect(await answering).toEqual({ kind: "resolved" });
  });
});

describe('"Keep mine" and "It is a duplicate" on a bill', () => {
  it("fills the VAT of the bill, not of an expense", async () => {
    const { org, bill } = await booked("rv-keep");
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId: org,
        direction: "purchase",
        kind: "bill",
        source: "mydata_received",
        externalRef: "rv-keep-mark",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-12-14",
        bookedVat: "24.00",
      })
      .returning();
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: "possible_duplicate",
        documentId: bill.id,
        inboxItemId: row.id,
        detailJson: { reason: "duplicate" },
      })
      .returning();
    const raw = vi.fn(async () => {});
    const hook = Object.assign(raw, { prepare: fill.prepare });

    expect(await resolveFlag(org, flag.id, "duplicate", hook)).toEqual({
      kind: "dismissed",
    });

    expect((await billOf(bill.id)).vatTotal).toBe("24.00");
    expect(raw).not.toHaveBeenCalled();
  });
});

describe('"same document" against a person\'s edit', () => {
  it("is refused after an edit of the newer bill's amounts", async () => {
    const { org, newer, flag } = await pair("rv-edit");
    await edited(org, newer.id, { fields: [], lines: true });
    expect(await merge(org, flag.id)).toEqual({
      kind: "unsupported",
      reason: "draft_edited",
    });
  });
});

describe("a record a person books without a supplier", () => {
  it("says that a supplier is missing", async () => {
    const org = await seedOrg(db, "rv-nobody");
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId: org,
        direction: "purchase",
        kind: "supplier_credit",
        source: "mydata_received",
        externalRef: "rv-nobody-mark",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-12-14",
      })
      .returning();

    const out = await createBillFromRecord(org, row.id, {
      prepare: async () => ({
        bill: {
          document: {
            orgId: org,
            kind: "bill",
            origin: "integration",
            integration: "mydata",
            issueDate: "2026-12-14",
            currencyCode: "EUR",
            content: {
              mode: "recorded",
              lines: [
                {
                  name: "Item",
                  quantity: "1",
                  unitPrice: "124.00",
                  netAmount: "124.00",
                  taxes: [],
                },
              ],
            },
          },
        },
      }),
    });

    expect(out).toEqual({ kind: "unsupported", reason: "supplier_required" });
    expect(await billsOf(org)).toHaveLength(0);
  });
});
