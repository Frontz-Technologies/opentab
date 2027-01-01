import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  inboxItems,
  INBOX_ITEM_STATUS,
  files as fileRows,
  documentAttachments,
} from "@opentab/db/schema";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { seedOrg, fileOfItem } from "./helpers/documents-fixtures";

import { purchasesOf, seedBill } from "./helpers/purchase-view";
const { dbHolder, files, storeFault } = vi.hoisted(() => ({
  storeFault: { on: false },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (key, bytes) => {
      if (storeFault.on) throw new Error("store down");
      files.set(key, bytes);
    },
  ),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  countSourceFilesSince,
  getStagedSource,
  ignoreStagedSource,
  listNotInvoiceSources,
  NOT_INVOICE_REASON,
  setReadState,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/inbox";
import { orgScope } from "./helpers/org-scope";

let n = 0;
const pdf = (text: string) => Buffer.from(`%PDF-1.7 ${text}`);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const input = (buffer: Buffer, over: Record<string, unknown> = {}) => {
  n++;
  return {
    buffer,
    name: "bill.pdf",
    mimeType: "application/pdf" as const,
    externalRef: `ref-${n}#${sha(buffer)}`.slice(0, 255),
    mailDate: "2026-03-09",
    ...over,
  };
};
const read = (over: Partial<ReadRecord> = {}): ReadRecord => ({
  kind: "invoice",
  amount: "124",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: "TPY 0012",
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
  ...over,
});

describe("stage and complete a mailbox file", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "stage-a");
    orgB = await seedOrg(ctx.db, "stage-b");
  });
  afterAll(async () => {
    await teardown();
  });

  async function stage(org: string, text: string) {
    const out = await stageSourceFile(
      orgScope(db(), org),
      org,
      input(pdf(text)),
    );
    if (out.kind !== "staged") throw new Error("expected staged");
    return out.inboxItemId;
  }
  const expenseCount = async (org: string) =>
    (await purchasesOf(db(), org)).length;

  it("keeps an unread row with the file and the mail date", async () => {
    const buffer = pdf("one");
    const id = await stage(orgA, "one");
    const row = await getStagedSource(db(), orgA, id);
    expect(row).toMatchObject({
      status: INBOX_ITEM_STATUS.UNMATCHED,
      source: "mailbox",
      amount: null,
      issueDate: null,
      mimeType: "application/pdf",
      rawPayloadJson: {
        mail: { date: "2026-03-09" },
        read: { state: "pending" },
      },
    });
    expect(files.get(row!.storageKey!)).toEqual(buffer);
    expect((await fileOfItem(db(), row!)).sha256).toBe(sha(buffer));
  });

  it("leaves nothing in the inbox when the store fails, and takes the file next time", async () => {
    const org = await seedOrg(db(), "stage-store-down");
    const file = input(pdf("store down"));
    const rows = () =>
      db().select().from(inboxItems).where(eq(inboxItems.orgId, org));

    storeFault.on = true;
    await expect(
      stageSourceFile(orgScope(db(), org), org, file),
    ).rejects.toThrow("store down");
    storeFault.on = false;
    expect(await rows()).toHaveLength(0);

    expect((await stageSourceFile(orgScope(db(), org), org, file)).kind).toBe(
      "staged",
    );
    expect(await rows()).toHaveLength(1);
  });

  it("answers duplicate for the same bytes, whatever the row status or the mail", async () => {
    const id = await stage(orgA, "twice");
    expect(
      await stageSourceFile(orgScope(db(), orgA), orgA, input(pdf("twice"))),
    ).toEqual({
      kind: "duplicate",
    });
    await ignoreStagedSource(db(), orgA, id, "other");
    expect(
      await stageSourceFile(orgScope(db(), orgA), orgA, input(pdf("twice"))),
    ).toEqual({
      kind: "duplicate",
    });
    const rows = await db()
      .select()
      .from(inboxItems)
      .where(
        eq(inboxItems.fileId, (await getStagedSource(db(), orgA, id))!.fileId!),
      );
    expect(rows).toHaveLength(1);
  });

  it("answers duplicate for bytes held by a bill or an invoice attachment", async () => {
    const bill = await seedBill(db(), orgA);
    const onExpense = pdf("on expense");
    const [billFile] = await db()
      .insert(fileRows)
      .values({
        orgId: orgA,
        storageKey: "x/e.pdf",
        sha256: sha(onExpense),
        mimeType: "application/pdf",
        size: 10,
        originalName: "e.pdf",
      })
      .returning();
    await db().insert(documentAttachments).values({
      orgId: orgA,
      documentId: bill.id,
      fileId: billFile.id,
      provenance: "original",
    });
    const invoice = await seedSaleDocument(db(), orgA, { number: "ST-1" });
    const onInvoice = pdf("on invoice");
    const [held] = await db()
      .insert(fileRows)
      .values({
        orgId: orgA,
        storageKey: "x/i.pdf",
        sha256: sha(onInvoice),
        mimeType: "application/pdf",
        size: 10,
        originalName: "i.pdf",
      })
      .returning();
    await db().insert(documentAttachments).values({
      orgId: orgA,
      documentId: invoice,
      fileId: held.id,
      provenance: "original",
    });
    expect(
      await stageSourceFile(orgScope(db(), orgA), orgA, input(onExpense)),
    ).toEqual({
      kind: "duplicate",
    });
    expect(
      await stageSourceFile(orgScope(db(), orgA), orgA, input(onInvoice)),
    ).toEqual({
      kind: "duplicate",
    });
  });

  it("stages bytes of an upload that no document holds", async () => {
    const abandoned = pdf("uploaded, form closed");
    await db()
      .insert(fileRows)
      .values({
        orgId: orgA,
        storageKey: "x/abandoned.pdf",
        sha256: sha(abandoned),
        mimeType: "application/pdf",
        size: 10,
        originalName: "a.pdf",
      });
    expect(
      (await stageSourceFile(orgScope(db(), orgA), orgA, input(abandoned)))
        .kind,
    ).toBe("staged");
  });

  it("does not treat another organisation's identical file as known", async () => {
    await stage(orgA, "shared");
    expect(
      (await stageSourceFile(orgScope(db(), orgB), orgB, input(pdf("shared"))))
        .kind,
    ).toBe("staged");
  });

  it("refuses input that is not a plain PDF or image with a clean name", async () => {
    const bad = [
      input(Buffer.alloc(0)),
      input(pdf("x"), { mimeType: "text/html" }),
      input(pdf("y"), { name: "a\u0000b.pdf" }),
      input(pdf("z"), { mailDate: "yesterday" }),
    ];
    for (const b of bad) {
      await expect(
        stageSourceFile(orgScope(db(), orgA), orgA, b),
      ).rejects.toThrow();
    }
  });

  it("counts mailbox files of one organisation since a time", async () => {
    const before = new Date(Date.now() - 1000);
    const orgC = await seedOrg(db(), "stage-count");
    await stage(orgC, "c1");
    await stage(orgC, "c2");
    expect(await countSourceFilesSince(db(), orgC, before)).toBe(2);
    expect(
      await countSourceFilesSince(db(), orgC, new Date(Date.now() + 5000)),
    ).toBe(0);
    const orgD = await seedOrg(db(), "stage-count-d");
    expect(await countSourceFilesSince(db(), orgD, before)).toBe(0);
  });

  it("completes a stored row into one draft expense, once", async () => {
    const id = await stage(orgA, "complete me");
    const before = await expenseCount(orgA);
    const unique = read({
      documentNumber: "Z-9",
      counterpartyTaxId: "EL999888777",
    });
    const first = await completeSourceRecord(orgA, id, unique);
    expect(first).toMatchObject({ kind: "created", inboxItemId: id });
    expect(await expenseCount(orgA)).toBe(before + 1);
    const row = await getStagedSource(db(), orgA, id);
    expect(row).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      amount: "124.00",
      issueDate: "2026-03-10",
      rawPayloadJson: { mail: { date: "2026-03-09" }, read: { state: "done" } },
    });
    expect(row?.bareNumber).toBe("Z-9");
    expect(await completeSourceRecord(orgA, id, unique)).toEqual({
      kind: "duplicate",
      inboxItemId: id,
    });
    expect(await expenseCount(orgA)).toBe(before + 1);
  });

  it("links a stored row to an expense the user already entered", async () => {
    const orgE = await seedOrg(db(), "stage-link");
    const expense = await seedBill(db(), orgE);
    const id = await stage(orgE, "regenerated");
    const outcome = await completeSourceRecord(orgE, id, read());
    expect(outcome).toMatchObject({ kind: "linked", expenseId: expense.id });
    expect(await expenseCount(orgE)).toBe(1);
  });

  it("does not complete another organisation's row", async () => {
    const id = await stage(orgA, "mine");
    expect(await completeSourceRecord(orgB, id, read())).toEqual({
      kind: "not_found",
    });
    expect(await getStagedSource(db(), orgB, id)).toBeNull();
    expect((await getStagedSource(db(), orgA, id))?.amount).toBeNull();
  });

  it("hides another organisation's row in a job's scope, whatever it asks for", async () => {
    const id = await stage(orgA, "scoped");
    const seenBy = (org: string) =>
      orgScope(db(), org)((tx) => getStagedSource(tx, orgA, id));
    expect(await seenBy(orgA)).not.toBeNull();
    expect(await seenBy(orgB)).toBeNull();
  });

  it("changes the read state only of an unread row of the organisation", async () => {
    const id = await stage(orgA, "state");
    expect(await setReadState(db(), orgB, id, "failed")).toBe(false);
    expect(await setReadState(db(), orgA, id, "no_ai")).toBe(true);
    expect(
      (await getStagedSource(db(), orgA, id))?.rawPayloadJson,
    ).toMatchObject({
      mail: { date: "2026-03-09" },
      read: { state: "no_ai" },
    });
    await completeSourceRecord(orgA, id, read({ documentNumber: "S-1" }));
    expect(await setReadState(db(), orgA, id, "failed")).toBe(false);
  });

  it("keeps a not-invoice file and blocks its twin", async () => {
    const orgF = await seedOrg(db(), "stage-import");
    const id = await stage(orgF, "newsletter");
    expect(await ignoreStagedSource(db(), orgB, id, NOT_INVOICE_REASON)).toBe(
      false,
    );
    expect(await ignoreStagedSource(db(), orgF, id, NOT_INVOICE_REASON)).toBe(
      true,
    );
    expect(
      await stageSourceFile(
        orgScope(db(), orgF),
        orgF,
        input(pdf("newsletter")),
      ),
    ).toEqual({
      kind: "duplicate",
    });
    expect((await listNotInvoiceSources(db(), orgF)).map((r) => r.id)).toEqual([
      id,
    ]);
    expect(await listNotInvoiceSources(db(), orgB)).toEqual([]);
  });
});
