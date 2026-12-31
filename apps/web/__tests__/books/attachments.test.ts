import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { files } from "@opentab/db/schema";
import {
  assertFileFree,
  attachFile,
  createBill,
  detachFile,
  FileGoneError,
  type NewDocument,
} from "@/lib/books";
import { asApp, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const bill = (issueDate = "2026-12-14"): NewDocument => ({
  orgId: org,
  kind: "bill",
  origin: "manual",
  counterpartyName: "Acme",
  issueDate,
  currencyCode: "EUR",
  content: {
    mode: "computed",
    lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
  },
});

const fileRow = async (values: {
  storedAt: Date | null;
  lastUsedAt?: Date;
}): Promise<string> =>
  (
    await db
      .insert(files)
      .values({
        orgId: org,
        storageKey: randomUUID(),
        sha256: randomUUID().replace(/-/g, "").repeat(2),
        mimeType: "application/pdf",
        size: 1,
        originalName: "bill.pdf",
        storedAt: values.storedAt,
        ...(values.lastUsedAt ? { lastUsedAt: values.lastUsedAt } : {}),
      })
      .returning({ id: files.id })
  )[0].id;

const makeBill = () =>
  asApp(db, org, (tx) => createBill(tx, { document: bill() }));

describe("file attachments without stored bytes", () => {
  it("refuses a file without bytes", async () => {
    const fileId = await fileRow({ storedAt: null });
    const made = await makeBill();
    const input = { orgId: org, documentId: made.id, fileId };
    await expect(assertFileFree(db, input)).rejects.toThrow(FileGoneError);
    await expect(
      asApp(db, org, (tx) =>
        attachFile(tx, { ...input, provenance: "manual" }),
      ),
    ).rejects.toThrow(FileGoneError);
  });

  it("detach bumps last_used_at", async () => {
    const fileId = await fileRow({
      storedAt: new Date(),
      lastUsedAt: new Date("2020-01-01"),
    });
    const made = await makeBill();
    const input = { orgId: org, documentId: made.id, fileId };
    await asApp(db, org, (tx) =>
      attachFile(tx, { ...input, provenance: "manual" }),
    );
    await asApp(db, org, (tx) => detachFile(tx, input));
    const [row] = await db
      .select({ lastUsedAt: files.lastUsedAt })
      .from(files)
      .where(and(eq(files.orgId, org), eq(files.id, fileId)));
    expect(row?.lastUsedAt?.getUTCFullYear()).toBeGreaterThan(2020);
  });
});
