import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  creditNotes,
  documentFlags,
  inboundDocuments,
  organisations,
  CREDIT_NOTE_STATUS,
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

const { applyCancellation, findSourceRow } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/record-dispatch");
const { emptyCounts } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/counts");
const { emptyCursor } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/cursor");

let teardown: () => Promise<void>;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe("a source row linked to a credit note", () => {
  it("is found with its credit note, and a cancellation of a note issued here only flags the row", async () => {
    const db = dbHolder.current;
    const [org] = await db
      .insert(organisations)
      .values({ name: "O", slug: "cn-target-cancel", countryCode: "GR" })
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
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-03-10",
        contactName: "Client",
        reason: "correction",
        origin: "opentab",
      })
      .returning();
    const [doc] = await db
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: org.id,
        countryCode: "GR",
        kind: "credit_note",
        source: "mydata_transmitted",
        externalRef: "400000000099999",
        matchedCreditNoteId: cn.id,
        status: 2,
      })
      .returning();

    const found = await findSourceRow(
      org.id,
      "mydata_transmitted",
      "400000000099999",
    );
    expect(found?.matchedCreditNoteId).toBe(cn.id);

    const counts = emptyCounts();
    await applyCancellation(
      {
        orgId: org.id,
        direction: "transmitted",
        startDate: "2026-01-01",
        dryRun: false,
        counts,
      },
      { invoiceMark: "400000000099999", cancellationMark: "400000000099998" },
      emptyCursor("2026-01-01", "production", "acct"),
    );

    const flags = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org.id));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "cancelled_in_source",
      inboundDocumentId: doc.id,
      expenseId: null,
      invoiceId: null,
    });
    // The credit note is left as it is: nothing is sent to the tax authority.
    const [after] = await db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.id, cn.id));
    expect(after.status).toBe(CREDIT_NOTE_STATUS.SENT);
  });
});
