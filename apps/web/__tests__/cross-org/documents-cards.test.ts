import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  saleRow,
  seedCreditNote,
  seedFlag,
  seedOrg,
} from "../helpers/documents-fixtures";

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

import { describeExceptions, listExceptions } from "@/lib/documents";

describe("cards: cross-org isolation", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgAId = await seedOrg(ctx.db, "xorg-cards-a");
    orgBId = await seedOrg(ctx.db, "xorg-cards-b");
  });
  afterAll(async () => {
    await teardown();
  });

  it("CO-1 a flag of org A on a credit note of org B shows nothing of B", async () => {
    const db = dbHolder.current;
    const foreign = await seedCreditNote(db, orgBId, {
      creditNoteNumber: "SECRET-9",
      contactName: "Org B Client",
      total: "777.00",
    });
    const row = await saleRow(db, orgAId, { kind: "credit_note" });
    await seedFlag(db, orgAId, {
      inboundDocumentId: row.id,
      creditNoteId: foreign.id,
    });
    const views = await describeExceptions(
      orgAId,
      await listExceptions(orgAId),
    );
    const text = JSON.stringify(views);
    expect(text).not.toContain("SECRET-9");
    expect(text).not.toContain("Org B Client");
    expect(text).not.toContain("777.00");
  });
});
