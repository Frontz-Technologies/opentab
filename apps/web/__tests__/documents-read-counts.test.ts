import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboundDocuments } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

import { seedBill } from "./helpers/purchase-view";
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
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { countOpenMailFiles, listExceptions } from "@/lib/documents";

// The mailbox status card counts files with the same read state the
// documents to-do list shows, and nothing else from that list.

describe("documents: mailbox read counts", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let n = 0;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "counts-a");
    otherOrgId = await seedOrg(ctx.db, "counts-b");
  });
  afterAll(async () => teardown());

  async function mailFile(
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
    forOrg = orgId,
  ) {
    n += 1;
    await dbHolder.current.insert(inboundDocuments).values({
      direction: "purchase",
      orgId: forOrg,
      countryCode: "GR",
      kind: "invoice",
      source: "mailbox",
      externalRef: `count-${n}`,
      fileName: `scan-${n}.pdf`,
      mimeType: "application/pdf",
      fileSize: 10,
      filePath: `${forOrg}/sources/${n}.pdf`,
      contentSha256: `sha-${n}`.padEnd(64, "0"),
      fetchedAt: new Date(),
      rawPayloadJson: { read: { state: "pending" } },
      ...over,
    });
  }

  async function freshOrg() {
    counter += 1;
    orgId = await seedOrg(dbHolder.current, `counts-x${counter}`);
  }

  it("counts a file being read apart from the others, and ignores unrelated to-dos", async () => {
    await freshOrg();
    await mailFile(); // staged just now, being read
    await mailFile({
      fetchedAt: new Date(Date.now() - 3 * 3_600_000),
      rawPayloadJson: { read: { state: "failed" } },
    });
    await mailFile({ rawPayloadJson: { read: { state: "no_ai" } } });
    await mailFile({ rawPayloadJson: { read: { state: "stopped" } } });
    await mailFile(
      { rawPayloadJson: { read: { state: "no_ai" } } },
      otherOrgId,
    );
    await seedBill(dbHolder.current, orgId);

    // The unrelated expense is on the to-do list, but not in the counts.
    const todo = await listExceptions(orgId);
    expect(todo.some((r) => r.kind === "expense_missing_category")).toBe(true);
    expect(await countOpenMailFiles(orgId)).toEqual({
      waiting: 1,
      needsAttention: 3,
    });
  });

  it("counts every mail file the to-do list shows: read ones, credit notes, flagged ones", async () => {
    await freshOrg();
    await mailFile({ rawPayloadJson: { read: { state: "done" } } });
    await mailFile({
      amount: "12.00",
      kind: "credit_note",
      rawPayloadJson: { read: { state: "done" } },
    });
    await mailFile({ rawPayloadJson: null });
    const [flagged] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mailbox",
        externalRef: "count-flagged",
        amount: "9.00",
        rawPayloadJson: { read: { state: "done" } },
      })
      .returning();
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: "possible_duplicate",
      inboundDocumentId: flagged.id,
    });

    const counts = await countOpenMailFiles(orgId);
    const todo = (await listExceptions(orgId)).filter(
      (r) => r.inboundDocumentId !== null,
    );
    expect(counts.waiting + counts.needsAttention).toBe(
      new Set(todo.map((r) => r.inboundDocumentId)).size,
    );
    expect(counts).toEqual({ waiting: 1, needsAttention: 3 });
  });
});
