import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems, INBOX_ITEM_STATUS } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";

import { purchaseFiles, purchasesOf } from "./helpers/purchase-view";
const { dbHolder, files } = vi.hoisted(() => ({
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
    (key, bytes) => files.set(key, bytes),
  ),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  ingestSourceRecord,
  READ_STATE,
  saveIncompleteReading,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/inbox";
import { orgScope } from "./helpers/org-scope";

// A bill can arrive twice: tax office report and mail attachment. Either order
// yields one expense, keeping the mail's file.

const buffer = Buffer.from("%PDF-1.7 the supplier bill");
const sha = createHash("sha256").update(buffer).digest("hex");
const read: ReadRecord = {
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: "TPY 0012",
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
};

describe("the same bill from the tax office and by mail", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  async function stageAndRead(orgId: string) {
    const staged = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-1#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    return {
      id: staged.inboxItemId,
      outcome: await completeSourceRecord(orgId, staged.inboxItemId, read),
    };
  }

  async function state(orgId: string) {
    const rows = await purchasesOf(db(), orgId);
    const attachments = rows.length
      ? await purchaseFiles(db(), rows[0].id)
      : [];
    return { rows, attachments };
  }

  it("the tax office first: the mail links to its expense and adds the file", async () => {
    const orgId = await seedOrg(db(), "tax-then-mail");
    const tax = await ingestSourceRecord(orgId, sourceRecord());
    expect(tax.kind).toBe("created");

    const { id, outcome } = await stageAndRead(orgId);
    const { rows, attachments } = await state(orgId);

    expect(rows).toHaveLength(1);
    expect(outcome).toMatchObject({
      kind: "linked",
      expenseId: rows[0].id,
    });
    expect(attachments).toHaveLength(1);
    expect(attachments[0].sha256).toBe(sha);
    const [mailRow] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    expect(mailRow.status).toBe(INBOX_ITEM_STATUS.MATCHED);
  });

  it("the mail first: the tax office record links to its expense, the file stays", async () => {
    const orgId = await seedOrg(db(), "mail-then-tax");
    const { outcome } = await stageAndRead(orgId);
    expect(outcome.kind).toBe("created");

    const tax = await ingestSourceRecord(orgId, sourceRecord());
    const { rows, attachments } = await state(orgId);

    expect(rows).toHaveLength(1);
    expect(tax).toMatchObject({ kind: "linked", expenseId: rows[0].id });
    expect(attachments).toHaveLength(1);
    expect(attachments[0].sha256).toBe(sha);
  });

  it("an incomplete reading stores the same number columns as a complete one", async () => {
    const completeOrg = await seedOrg(db(), "number-complete");
    const { id: completeId } = await stageAndRead(completeOrg);

    const incompleteOrg = await seedOrg(db(), "number-incomplete");
    const staged = await stageSourceFile(
      orgScope(db(), incompleteOrg),
      incompleteOrg,
      {
        buffer,
        name: "bill.pdf",
        mimeType: "application/pdf",
        externalRef: `mail-1#${sha}`,
        mailDate: "2026-03-11",
      },
    );
    if (staged.kind !== "staged") throw new Error("expected staged");
    const saved = await orgScope(
      db(),
      incompleteOrg,
    )((tx) =>
      saveIncompleteReading(
        tx,
        incompleteOrg,
        staged.inboxItemId,
        { documentNumber: "TPY 0012" },
        [READ_STATE.PENDING],
      ),
    );
    expect(saved).toBe(true);

    const numbers = async (id: string) => {
      const [r] = await db()
        .select({
          documentNumber: inboxItems.documentNumber,
          documentNumberNormalized: inboxItems.documentNumberNormalized,
          bareNumber: inboxItems.bareNumber,
        })
        .from(inboxItems)
        .where(eq(inboxItems.id, id));
      return r;
    };
    const complete = await numbers(completeId);
    expect(complete.bareNumber).toBe("TPY 0012");
    expect(await numbers(staged.inboxItemId)).toEqual(complete);
  });
});
