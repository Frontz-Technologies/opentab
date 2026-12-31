import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  files,
  inboxItems,
  paymentAllocations,
  payments,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import {
  asksPaidOnDocumentDate,
  getInboxDraft,
  waitingItemOfFile,
  NOT_INVOICE_REASON,
} from "@/lib/inbox";
import { seedOrg, seedFile, fileOfItem } from "./helpers/documents-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "./helpers/capability-fixtures";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The rate look-up opens its own scope: give it the test db.
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) => real.inOrg(who, fn, { ...options, base: held.db as never }),
  };
});

let db: Db;
let teardown: () => Promise<void>;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  other = await seedOrg(db as never, "screens-other");
});
afterAll(async () => {
  await teardown();
});

let n = 0;

/** A file of the mailbox; unmatched unless `over` says otherwise. */
async function mail(
  over: Partial<typeof inboxItems.$inferInsert> = {},
  read: Record<string, unknown> = { state: "failed" },
) {
  n += 1;
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId: ORG,
      direction: "purchase",
      kind: "bill",
      source: "mailbox",
      externalRef: `screens-${n}`,
      fileId: (
        await seedFile(db, ORG, {
          originalName: `scan-${n}.pdf`,
          sha256: String(n).padStart(64, "c"),
        })
      ).id,
      rawPayloadJson: { read },
      ...over,
    })
    .returning();
  return row;
}

async function bill(paidOn?: string) {
  const made = await execute(
    "create_bill",
    {
      counterpartyName: `Screens ${++n}`,
      issueDate: "2026-07-14",
      currencyCode: "EUR",
      lines: [{ name: "Paper", quantity: "1", unitPrice: "100.00", taxes: [] }],
      ...(paidOn && { paidOn }),
    },
    ctxFor(db),
  );
  if (!made.ok) throw new Error(made.error.message);
  return (made.data as { id: string }).id;
}

const receiptOf = (billId: string, read: Record<string, unknown> = {}) =>
  mail(
    {
      kind: "bill",
      isReceipt: true,
      documentId: billId,
      status: INBOX_ITEM_STATUS.MATCHED,
    },
    { state: "done", ...read },
  );

describe("asksPaidOnDocumentDate", () => {
  it("B55: asks for a receipt that proves nothing and asks for nothing", async () => {
    const id = await bill();
    await receiptOf(id, { quote: "Total 100.00" });
    expect(await asksPaidOnDocumentDate(db, ORG, id)).toEqual({
      quote: "Total 100.00",
    });
    expect(await asksPaidOnDocumentDate(db, other, id)).toBeNull();
  });

  it("B56: does not ask for a file that asks for money, or for no receipt", async () => {
    const demanding = await bill();
    await receiptOf(demanding, { paymentDemand: true });
    const plain = await bill();
    expect(await asksPaidOnDocumentDate(db, ORG, demanding)).toBeNull();
    expect(await asksPaidOnDocumentDate(db, ORG, plain)).toBeNull();
  });

  it("does not ask again once a payment was undone", async () => {
    const id = await bill("2026-07-14");
    await receiptOf(id);
    const [paid] = await db
      .select({ id: payments.id })
      .from(payments)
      .innerJoin(
        paymentAllocations,
        eq(paymentAllocations.paymentId, payments.id),
      )
      .where(
        and(eq(payments.orgId, ORG), eq(paymentAllocations.documentId, id)),
      );
    const undone = await execute("void_payment", { id: paid.id }, ctxFor(db));
    expect(undone).toMatchObject({ ok: true });
    expect(await asksPaidOnDocumentDate(db, ORG, id)).toBeNull();
  });
});

describe("getInboxDraft", () => {
  it("gives an unread file no total, never 0.00", async () => {
    const row = await mail();
    expect(await getInboxDraft(db, ORG, row.id)).toMatchObject({
      total: null,
      totalUnchecked: false,
      storageKey: (await fileOfItem(db, row)).storageKey,
    });
  });

  it("marks the total of a half-read file for checking", async () => {
    const row = await mail({}, { state: "incomplete", total: "42.50" });
    expect(await getInboxDraft(db, ORG, row.id)).toMatchObject({
      total: "42.50",
      totalUnchecked: true,
    });
  });

  it("opens a file set aside as no invoice, and another organisation's never", async () => {
    const row = await mail({
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: NOT_INVOICE_REASON,
    });
    expect(await getInboxDraft(db, ORG, row.id)).toMatchObject({ id: row.id });
    expect(await getInboxDraft(db, other, row.id)).toBeNull();
  });

  it("names the bill that stands on the item already", async () => {
    const id = await bill();
    const row = await receiptOf(id);
    expect(await getInboxDraft(db, ORG, row.id)).toEqual({ booked: id });
  });
});

describe("waitingItemOfFile (D35)", () => {
  it("finds the item a file waits as, in its own organisation only", async () => {
    const row = await mail();
    const { sha256: sha } = await fileOfItem(db, row);
    expect(await waitingItemOfFile(db, ORG, sha)).toEqual({
      id: row.id,
      creditNote: false,
    });
    expect(await waitingItemOfFile(db, other, sha)).toBeNull();
    const gone = await mail();
    const goneFile = await fileOfItem(db, gone);
    await db
      .update(files)
      .set({ storedAt: null })
      .where(eq(files.id, goneFile.id));
    expect(await waitingItemOfFile(db, ORG, goneFile.sha256)).toBeNull();
  });
});
