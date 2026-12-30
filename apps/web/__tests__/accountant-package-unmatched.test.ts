import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  accountantPackages,
  documentFlags,
  inboundDocuments,
  userPreferences,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { readZip } from "./helpers/read-zip";
import {
  seedInvoice,
  seedOrgWithUser,
  seedReceived,
  writeUpload,
} from "./helpers/accountant-package-fixture";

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
vi.mock("@/lib/invoicing", () => ({
  renderInvoicePdf: vi.fn(async () => ({ pdf: Buffer.from("%PDF") })),
  renderCreditNotePdf: vi.fn(async () => ({ pdf: Buffer.from("%PDF") })),
}));

import { buildPackage, getMonthChecklist } from "@/lib/accountant-package";

const PERIOD = "2026-03";

describe("accountant package: unmatched source records", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let uploads: string;
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let other: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let withFileId: string;
  const previousUploads = process.env.UPLOADS_DIR;

  const record = (orgId: string, n: string, fields = {}) => ({
    direction: "purchase" as const,
    orgId,
    countryCode: "GR",
    kind: "invoice",
    source: "mailbox",
    externalRef: `ref-${n}`,
    status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
    ...fields,
  });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    uploads = await mkdtemp(join(tmpdir(), "acc-unm-"));
    process.env.UPLOADS_DIR = uploads;
    org = await seedOrgWithUser(db, "unm-a");
    other = await seedOrgWithUser(db, "unm-b");

    const key = `${org.orgId}/sources/credit.pdf`;
    await writeUpload(uploads, key, "supplier credit note");
    const [withFile] = await db
      .insert(inboundDocuments)
      .values(
        record(org.orgId, "1", {
          issueDate: "2026-03-05",
          counterpartyName: "Supplier X",
          documentNumber: "CN-77",
          filePath: key,
          fileName: "credit.pdf",
          mimeType: "application/pdf",
        }),
      )
      .returning();
    withFileId = withFile.id;
    await db.insert(documentFlags).values({
      orgId: org.orgId,
      kind: "possible_duplicate",
      inboundDocumentId: withFileId,
    });
    // No date and no supplier: counts in the month it was fetched, named by file.
    await db.insert(inboundDocuments).values(
      record(org.orgId, "2", {
        fileName: "scan-0042.pdf",
        fetchedAt: new Date("2026-03-20T10:00:00Z"),
      }),
    );
    // Left out: ignored, other month, linked to an expense, other org.
    const expense = await seedReceived(db, org.orgId);
    await db.insert(inboundDocuments).values([
      record(org.orgId, "3", {
        issueDate: "2026-03-06",
        status: INBOUND_DOCUMENT_STATUS.IGNORED,
      }),
      record(org.orgId, "4", { issueDate: "2026-04-02" }),
      record(org.orgId, "5", {
        issueDate: "2026-03-07",
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: expense.id,
      }),
      record(other.orgId, "6", { issueDate: "2026-03-08" }),
    ]);
    await seedInvoice(db, org, { origin: "external", invoiceNumber: "TAX-1" });
  });

  afterAll(async () => {
    await teardown();
    await rm(uploads, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploads;
  });

  it("counts and lists the month's unmatched records, once each", async () => {
    const checklist = await getMonthChecklist(org.orgId, PERIOD);

    expect(checklist.counts.unmatched).toBe(2);
    expect(checklist.unmatched.map((u) => u.counterparty).sort()).toEqual([
      "Supplier X",
      "scan-0042",
    ]);
    expect(checklist.unmatched[0].documentType).toBe("source-record");
    // Not listed again as a to-do row or as a flag row.
    expect(checklist.exceptions.map((e) => e.kind)).not.toContain(
      "unprocessed_source_record",
    );
    expect(checklist.exceptions.map((e) => e.kind)).not.toContain("open_flag");
    // The record without a file is not a "missing file" row.
    expect(checklist.missing.map((m) => m.documentType)).toEqual(["expense"]);
    // An invoice from the tax office without a file is its own count.
    expect(checklist.counts.unavailable).toBe(1);
  });

  it("puts the stored file in a folder in the creator's language", async () => {
    await db
      .insert(userPreferences)
      .values({ userId: org.userId, locale: "el" });
    const [pkg] = await db
      .insert(accountantPackages)
      .values({
        orgId: org.orgId,
        createdBy: org.userId,
        period: PERIOD,
        status: "building",
      })
      .returning();
    await buildPackage(org.orgId, pkg.id);
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    const zip = readZip(await readFile(join(uploads, row.filePath!)));

    const names = [...zip.keys()];
    const stored = names.filter((n) => n.startsWith("προς-έλεγχο/"));
    expect(stored).toHaveLength(1);
    expect(zip.get(stored[0])!.toString()).toBe("supplier credit note");

    const text = zip.get("MISSING.txt")!.toString("utf8");
    expect(text).toContain("Προς έλεγχο | 2026-03-05 | Supplier X | CN-77");
    expect(text).toContain("Προς έλεγχο | 2026-03-20 | scan-0042 | -");
    expect(text).toContain("1 εκδοθέντα παραστατικά από την εφορία");
  });
});
