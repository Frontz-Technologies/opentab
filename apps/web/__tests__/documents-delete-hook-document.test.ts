import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import { asApp, createDocument } from "./books/writer-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";
import { storedRecord } from "./helpers/bill-matching-fixtures";
import {
  markSourceRecordsDeleted,
  releaseSourceRecords,
} from "@/lib/documents/delete-hook";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => teardown());

const link = async (org: string, documentId: string) => {
  const row = await storedRecord(db, org);
  await db
    .update(inboundDocuments)
    .set({ documentId, status: INBOUND_DOCUMENT_STATUS.MATCHED })
    .where(eq(inboundDocuments.id, row.id));
  return row.id;
};
const reread = async (id: string) =>
  (
    await db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id))
  )[0];

describe("N-12: removing a document frees its source records", () => {
  it("marks the records of a deleted document ignored, so no sibling books it again", async () => {
    const org = await seedOrg(db, "dh-mark");
    const other = await seedOrg(db, "dh-mark-other");
    const bill = await createDocument(db, org, "bill");
    const foreignBill = await createDocument(db, other, "bill");
    const mine = await link(org, bill);
    const theirs = await link(other, foreignBill);
    await asApp(db, org, (tx) =>
      markSourceRecordsDeleted(tx, org, { documentId: bill }),
    );
    expect(await reread(mine)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "user_deleted",
    });
    expect((await reread(theirs)).status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  it("returns the records of a document the engine made to unmatched", async () => {
    const org = await seedOrg(db, "dh-release");
    const other = await seedOrg(db, "dh-release-other");
    const bill = await createDocument(db, org, "bill");
    const foreignBill = await createDocument(db, other, "bill");
    const mine = await link(org, bill);
    const theirs = await link(other, foreignBill);
    await asApp(db, org, (tx) =>
      releaseSourceRecords(tx, org, { documentId: bill }),
    );
    expect(await reread(mine)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      documentId: null,
      linkMethod: null,
    });
    expect((await reread(theirs)).documentId).toBe(foreignBill);
  });
});
