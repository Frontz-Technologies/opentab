import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  CREDIT_NOTE_STATUS,
  creditNotes,
  inboundDocuments,
  organisations,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { markSourceRecordsDeleted } from "@/lib/documents";
import { deleteCreditNoteRow } from "@/lib/invoicing";

let teardown: () => Promise<void>;
let n = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

async function seedLinked() {
  const db = dbHolder.current;
  const [org] = await db
    .insert(organisations)
    .values({ name: "O", slug: `del-cn-${++n}`, countryCode: "GR" })
    .returning();
  const [contact] = await db
    .insert(contacts)
    .values({ orgId: org.id, displayName: "Client" })
    .returning();
  const [cn] = await db
    .insert(creditNotes)
    .values({
      orgId: org.id,
      contactId: contact.id,
      issueDate: "2026-03-10",
      contactName: "Client",
      reason: "correction",
    })
    .returning();
  const [doc] = await db
    .insert(inboundDocuments)
    .values({
      direction: "purchase",
      orgId: org.id,
      countryCode: "GR",
      kind: "credit_note",
      externalRef: `ref-${n}`,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedCreditNoteId: cn.id,
    })
    .returning();
  return { db, org, cn, doc };
}

const reread = (
  db: ReturnType<typeof seedLinked> extends Promise<infer T>
    ? T extends { db: infer D }
      ? D
      : never
    : never,
  id: string,
) => db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id));

describe("deleting a credit note linked to a stored document", () => {
  it("marks the stored row ignored, so it is not left matched with no target", async () => {
    const { db, org, cn, doc } = await seedLinked();
    await deleteCreditNoteRow(org.id, cn.id);
    const [row] = await reread(db, doc.id);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(row.ignoreReason).toBe("user_deleted");
    expect(row.matchedCreditNoteId).toBeNull();
  });

  it("deletes nothing when the credit note was issued meanwhile", async () => {
    const { db, org, cn, doc } = await seedLinked();
    await db
      .update(creditNotes)
      .set({ status: CREDIT_NOTE_STATUS.SENT })
      .where(eq(creditNotes.id, cn.id));
    expect(await deleteCreditNoteRow(org.id, cn.id)).toBe(false);
    expect(
      await db.select().from(creditNotes).where(eq(creditNotes.id, cn.id)),
    ).toHaveLength(1);
    const [row] = await reread(db, doc.id);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  it("leaves another organisation's row alone", async () => {
    const a = await seedLinked();
    const b = await seedLinked();
    await a.db.transaction((tx) =>
      markSourceRecordsDeleted(tx as never, b.org.id, {
        creditNoteId: a.cn.id,
      }),
    );
    const [row] = await reread(a.db, a.doc.id);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  it("the foreign key clears the link when the note is deleted without the hook", async () => {
    const { db, cn, doc } = await seedLinked();
    await db.delete(creditNotes).where(eq(creditNotes.id, cn.id));
    const [row] = await reread(db, doc.id);
    expect(row.matchedCreditNoteId).toBeNull();
  });
});
