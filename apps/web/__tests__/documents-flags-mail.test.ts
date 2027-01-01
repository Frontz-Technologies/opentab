import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedOrg,
  sourceRecord,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";
import { purchaseFiles, purchasesOf, seedBill } from "./helpers/purchase-view";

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
  stageSourceFile,
  type ReadRecord,
} from "@/lib/inbox";
import { resolveFlag } from "./helpers/inbox-writers";
import { orgScope } from "./helpers/org-scope";

// A flag on a mail file: only the tax office may overwrite amounts, and
// "duplicate" or "keep mine" attach the mail's file to the existing bill.

let n = 0;
const read = (over: Partial<ReadRecord> = {}): ReadRecord => ({
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: null,
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
  ...over,
});

describe("flags on a mail file", () => {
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

  async function mailFlag(orgId: string, over: Partial<ReadRecord>) {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 mail file ${n}`);
    const sha = createHash("sha256").update(buffer).digest("hex");
    const staged = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${n}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    const outcome = await completeSourceRecord(
      orgId,
      staged.inboxItemId,
      read(over),
    );
    if (outcome.kind !== "flagged") throw new Error("expected a flag");
    return { docId: staged.inboxItemId, flagId: outcome.flagIds[0], sha };
  }

  const attachments = (documentId: string) => purchaseFiles(db(), documentId);
  const totalOf = async (orgId: string, id: string) =>
    (await purchasesOf(db(), orgId)).find((b) => b.id === id)?.total;

  it("never overwrites amounts from a mail file", async () => {
    const orgId = await seedOrg(db(), "fm-use-source");
    const bill = await seedBill(db(), orgId);
    const { flagId } = await mailFlag(orgId, {
      amount: "104.00",
      documentNumber: "TPY12",
    });
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);

    expect(await resolveWithShownAmounts(db(), orgId, flagId)).toEqual({
      kind: "unsupported",
    });
    expect(await totalOf(orgId, bill.id)).toBe("124.00");
  });

  it("still applies the total of a tax office record", async () => {
    const orgId = await seedOrg(db(), "fm-use-tax");
    const bill = await seedBill(db(), orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "104.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected a flag");
    expect(
      await resolveWithShownAmounts(
        db(),
        orgId,
        out.flagIds[0],
        fillOf("104.00", "20.14"),
      ),
    ).toEqual({ kind: "resolved" });
    expect(await totalOf(orgId, bill.id)).toBe("104.00");
  });

  it.each([
    [
      "duplicate",
      { amount: "124.00", documentNumber: "TPY12", counterpartyTaxId: null },
    ],
    ["keep", { amount: "104.00", documentNumber: "TPY12" }],
  ] as const)(
    "%s links the mail file to the bill and attaches it once",
    async (action, over) => {
      const orgId = await seedOrg(db(), `fm-${action}`);
      const bill = await seedBill(db(), orgId);
      const { docId, flagId, sha } = await mailFlag(orgId, over);

      const first = await resolveFlag(orgId, flagId, action);
      expect(first.kind).toMatch(/resolved|dismissed/);
      const [row] = await db()
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, docId));
      expect(row).toMatchObject({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: bill.id,
      });
      const [flag] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flagId));
      expect(flag.status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
      const files1 = await attachments(bill.id);
      expect(files1).toHaveLength(1);
      expect(files1[0].sha256).toBe(sha);
      expect(await totalOf(orgId, bill.id)).toBe("124.00");

      // a second click, or a second tab
      expect(await resolveFlag(orgId, flagId, action)).toEqual({
        kind: "unsupported",
        reason: "already_settled",
      });
      expect(await attachments(bill.id)).toHaveLength(1);
    },
  );

  it("links a tax office record's duplicate flag like a mail file", async () => {
    const orgId = await seedOrg(db(), "fm-tax-dup");
    await seedBill(db(), orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ counterpartyTaxId: undefined }),
    );
    if (out.kind !== "flagged") throw new Error("expected a flag");
    await resolveFlag(orgId, out.flagIds[0], "duplicate");
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, out.inboxItemId));
    expect(row.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(row.linkMethod).toBe("entered");
  });
});
