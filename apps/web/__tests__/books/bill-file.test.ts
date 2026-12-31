import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentAttachments, documents, files } from "@opentab/db/schema";
import { assertFileFree } from "@/lib/books/attachments";
import { createBill, type NewDocument } from "@/lib/books";
import { asApp, closePeriod, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const storedFile = async (orgId: string) =>
  (
    await db
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey: randomUUID(),
        sha256: randomUUID().replace(/-/g, "").repeat(2),
        mimeType: "application/pdf",
        size: 1,
        originalName: "bill.pdf",
      })
      .returning({ id: files.id })
  )[0].id;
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
const make = (input: Omit<Parameters<typeof createBill>[1], "document">) =>
  asApp(db, org, (tx) => createBill(tx, { document: bill(), ...input }));
const filesOf = (documentId: string) =>
  db
    .select()
    .from(documentAttachments)
    .where(eq(documentAttachments.documentId, documentId));
const count = async () => (await db.select().from(documents)).length;

describe("createBill with a file (D18)", () => {
  it("attaches it with the bill; the same attempt again adds nothing (B23)", async () => {
    const fileId = await storedFile(org);
    const input = {
      fileId,
      paidOn: "2026-12-14",
      importIdempotencyKey: "form:1",
    };
    const made = await make(input);
    const again = await make(input);
    expect(again).toMatchObject({ id: made.id, created: false });
    expect(await filesOf(made.id)).toMatchObject([
      { fileId, provenance: "manual" },
    ]);
  });

  it("takes the file's lock with the rights of the app role", async () => {
    const fileId = await storedFile(org);
    const role = await asApp(db, org, async (tx) => {
      await assertFileFree(tx, { orgId: org, documentId: org, fileId });
      return (await tx.execute(sql`select current_user as name`)) as {
        rows: unknown[];
      };
    });
    expect(role.rows).toEqual([{ name: "opentab_app" }]);
  });

  it("leaves no bill when the file is not the organisation's", async () => {
    const fileId = await storedFile(other);
    const before = await count();
    await expect(make({ fileId })).rejects.toMatchObject({
      code: "file_gone",
    });
    expect(await count()).toBe(before);
  });

  it("leaves no bill and no attachment when the payment is refused", async () => {
    const fileId = await storedFile(org);
    await closePeriod(db, org, "2025-01-01", "2025-01-31");
    const before = await count();
    await expect(make({ fileId, paidOn: "2025-01-15" })).rejects.toThrow(
      /closed period/,
    );
    expect(await count()).toBe(before);
    expect(
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.fileId, fileId)),
    ).toEqual([]);
  });

  it("B22: refuses a file that another bill has, and names that bill", async () => {
    const fileId = await storedFile(org);
    const first = await make({ fileId });
    const before = await count();
    await expect(make({ fileId, paidOn: "2026-12-14" })).rejects.toMatchObject({
      code: "file_in_use",
      documentId: first.id,
    });
    expect(await count()).toBe(before);
    expect(await filesOf(first.id)).toHaveLength(1);
  });
});
