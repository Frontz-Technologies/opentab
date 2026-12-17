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

import { linkDocumentToCreditNote } from "@/lib/documents/link";
import type { SaleFields } from "@/lib/documents/identity-sale";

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

async function seed() {
  const db = dbHolder.current;
  const [org] = await db
    .insert(organisations)
    .values({ name: "O", slug: `link-cn-${++n}`, countryCode: "GR" })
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
      origin: "external",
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
    })
    .returning();
  return { db, org, cn, doc };
}

const link = (
  db: typeof dbHolder.current,
  orgId: string,
  docId: string,
  cnId: string,
  agrees?: (sale: SaleFields) => boolean,
) =>
  db.transaction((tx) =>
    linkDocumentToCreditNote(tx as never, orgId, docId, cnId, "number", agrees),
  );

describe("linkDocumentToCreditNote", () => {
  it("links an unmatched row, and a repeat is not a failure", async () => {
    const { db, org, cn, doc } = await seed();
    expect(await link(db, org.id, doc.id, cn.id)).toBe("linked");
    expect(await link(db, org.id, doc.id, cn.id)).toBe("linked");
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(row).toMatchObject({
      matchedCreditNoteId: cn.id,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: "number",
    });
  });

  it("does not link a credit note of another organisation", async () => {
    const a = await seed();
    const b = await seed();
    expect(await link(a.db, a.org.id, a.doc.id, b.cn.id)).toBe("lost");
    const [row] = await a.db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, a.doc.id));
    expect(row.matchedCreditNoteId).toBeNull();
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("does not claim a row that is already linked to another credit note", async () => {
    const a = await seed();
    const [other] = await a.db
      .insert(creditNotes)
      .values({
        orgId: a.org.id,
        contactId: a.cn.contactId,
        issueDate: "2026-03-11",
        contactName: "Client",
        reason: "correction",
      })
      .returning();
    expect(await link(a.db, a.org.id, a.doc.id, a.cn.id)).toBe("linked");
    expect(await link(a.db, a.org.id, a.doc.id, other.id)).toBe("lost");
  });

  it("hands the stored values to the check and links nothing when it refuses", async () => {
    const { db, org, cn, doc } = await seed();
    await db
      .update(creditNotes)
      .set({ creditNoteNumber: "CN-7", total: "-50.00", taxAmount: "-9.68" })
      .where(eq(creditNotes.id, cn.id));
    const seen: SaleFields[] = [];
    const refuse = (sale: SaleFields) => {
      seen.push(sale);
      return false;
    };
    expect(await link(db, org.id, doc.id, cn.id, refuse)).toBe("differs");
    expect(seen).toMatchObject([
      { number: "CN-7", total: "-50.00", taxAmount: "-9.68", cancelled: false },
    ]);
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(await link(db, org.id, doc.id, cn.id, () => true)).toBe("linked");
  });

  it("tells the check when the credit note is cancelled", async () => {
    const { db, org, cn, doc } = await seed();
    await db
      .update(creditNotes)
      .set({ status: CREDIT_NOTE_STATUS.CANCELLED })
      .where(eq(creditNotes.id, cn.id));
    let cancelled: boolean | undefined;
    await link(db, org.id, doc.id, cn.id, (sale) => {
      cancelled = sale.cancelled;
      return true;
    });
    expect(cancelled).toBe(true);
  });
});
