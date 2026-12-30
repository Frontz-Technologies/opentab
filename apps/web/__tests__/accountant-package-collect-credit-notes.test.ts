import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, creditNotes, CREDIT_NOTE_STATUS } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";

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

import { collectPackageDocuments } from "@/lib/accountant-package/collect-documents";

describe("collectPackageDocuments credit notes", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => {
    await teardown();
  });

  it("renders our own credit note but marks an external one unavailable", async () => {
    const db = dbHolder.current;
    const org = await seedOrgWithUser(db, "collect-cn");
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org.orgId, displayName: "Client" })
      .returning();
    const make = async (origin: string, number: string) =>
      (
        await db
          .insert(creditNotes)
          .values({
            orgId: org.orgId,
            contactId: contact.id,
            status: CREDIT_NOTE_STATUS.SENT,
            issueDate: "2026-03-10",
            contactName: "Client",
            reason: "correction",
            creditNoteNumber: number,
            origin,
          })
          .returning()
      )[0];
    const mine = await make("opentab", "CN-1");
    const theirs = await make("external", "X-1");

    const entries = await collectPackageDocuments(org.orgId, "2026-03");
    const sourceOf = (id: string) =>
      entries.find((e) => e.documentId === id)?.source;
    expect(sourceOf(mine.id)).toEqual({
      kind: "credit-note-render",
      id: mine.id,
    });
    expect(sourceOf(theirs.id)).toEqual({ kind: "unavailable" });
  });
});
