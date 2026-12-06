import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  accountantPackages,
  userPreferences,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { readZip } from "./helpers/read-zip";
import {
  attachToExpense,
  attachToInvoice,
  seedCreditNote,
  seedInvoice,
  seedOrgWithUser,
  seedReceived,
  writeUpload,
} from "./helpers/accountant-package-fixture";

const { dbHolder, renderInvoiceMock, renderCreditNoteMock } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    renderInvoiceMock: vi.fn(),
    renderCreditNoteMock: vi.fn(),
  }),
);

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing", () => ({
  renderInvoicePdf: renderInvoiceMock,
  renderCreditNotePdf: renderCreditNoteMock,
}));

import { buildPackage, getMonthChecklist } from "@/lib/accountant-package";

const PERIOD = "2026-03";

describe("accountant package build", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let uploads: string;
  let a: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let b: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let opentabInvoiceId: string;
  let creditNoteId: string;
  const previousUploads = process.env.UPLOADS_DIR;
  const previousS3 = process.env.S3_ENDPOINT;

  async function newPackage(
    org: typeof a,
    period = PERIOD,
    status = "building",
  ) {
    const [row] = await db
      .insert(accountantPackages)
      .values({ orgId: org.orgId, createdBy: org.userId, period, status })
      .returning();
    return row;
  }

  async function zipOf(filePath: string) {
    return readZip(await readFile(join(uploads, filePath)));
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    uploads = await mkdtemp(join(tmpdir(), "acc-pkg-"));
    process.env.UPLOADS_DIR = uploads;
    delete process.env.S3_ENDPOINT;

    a = await seedOrgWithUser(db, "pkg-a");
    b = await seedOrgWithUser(db, "pkg-b");

    // Issued in March: one OpenTab invoice (rendered), two external with files.
    const own = await seedInvoice(db, a, {
      invoiceNumber: "INV-1",
      contactName: "Acme",
    });
    opentabInvoiceId = own.id;
    for (const [i, name] of ["Alpha", "Βήτα Α.Ε."].entries()) {
      const inv = await seedInvoice(db, a, {
        origin: "external",
        invoiceNumber: `EXT-${i + 1}`,
        contactName: name,
        issueDate: "2026-03-20",
      });
      const key = `${a.orgId}/sources/ext-${i}.pdf`;
      await writeUpload(uploads, key, `external ${i}`);
      await attachToInvoice(db, inv.id, key);
    }
    creditNoteId = (
      await seedCreditNote(db, a, {
        contactName: "Acme",
        creditNoteNumber: "CN-1",
      })
    ).id;

    // Excluded from the month.
    await seedInvoice(db, a, { issueDate: "2026-02-28" });
    await seedInvoice(db, a, { issueDate: "2026-04-01" });
    await seedInvoice(db, a, {
      status: INVOICE_STATUS.DRAFT,
      invoiceNumber: null,
    });
    await seedInvoice(db, a, { status: INVOICE_STATUS.CANCELLED });
    await seedCreditNote(db, a, { status: CREDIT_NOTE_STATUS.DRAFT });
    await seedCreditNote(db, a, { status: CREDIT_NOTE_STATUS.CANCELLED });

    // Received: three with a file, one without.
    for (let i = 1; i <= 3; i++) {
      const exp = await seedReceived(db, a.orgId, {
        contactName: `Supplier ${i}`,
        supplierInvoiceNumber: `S-${i}`,
      });
      const key = `${a.orgId}/expenses/exp-${i}.pdf`;
      await writeUpload(uploads, key, `expense ${i}`);
      await attachToExpense(db, exp.id, key);
    }
    await seedReceived(db, a.orgId, {
      contactName: "No File Ltd",
      supplierInvoiceNumber: "S-4",
    });

    // Another org: must never appear.
    await seedInvoice(db, b, { contactName: "Other Org Client" });
    const otherExp = await seedReceived(db, b.orgId, {
      contactName: "Other Org Supplier",
    });
    const otherKey = `${b.orgId}/expenses/secret.pdf`;
    await writeUpload(uploads, otherKey, "other org secret");
    await attachToExpense(db, otherExp.id, otherKey);
  });

  afterAll(async () => {
    await teardown();
    await rm(uploads, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploads;
    if (previousS3 !== undefined) process.env.S3_ENDPOINT = previousS3;
  });

  function mockRenderers() {
    renderInvoiceMock
      .mockReset()
      .mockImplementation(async (orgId, id) =>
        orgId === a.orgId && id === opentabInvoiceId
          ? { pdf: Buffer.from("%PDF rendered invoice") }
          : null,
      );
    renderCreditNoteMock
      .mockReset()
      .mockImplementation(async (orgId, id) =>
        orgId === a.orgId && id === creditNoteId
          ? { pdf: Buffer.from("%PDF rendered credit note") }
          : null,
      );
  }

  it("builds issued/, received/ and MISSING.txt for the month", async () => {
    mockRenderers();
    const pkg = await newPackage(a);

    const result = await buildPackage(a.orgId, pkg.id);

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("ready");
    expect(row.entryCount).toBe(7);
    expect(row.missingCount).toBe(1);
    expect(row.fileSize).toBe(result.fileSize);
    expect(row.fileSize).toBeGreaterThan(0);
    expect(row.filePath).toBe(`${a.orgId}/packages/${pkg.id}.zip`);
    expect(row.expiresAt!.getTime()).toBeGreaterThan(Date.now());

    const zip = await zipOf(row.filePath!);
    const names = [...zip.keys()].sort();
    const issued = names.filter((n) => n.startsWith("issued/"));
    const received = names.filter((n) => n.startsWith("received/"));
    expect(issued).toEqual([
      "issued/2026-03-10_Acme_INV-1.pdf",
      "issued/2026-03-12_Acme_CN-1.pdf",
      "issued/2026-03-20_Alpha_EXT-1.pdf",
      "issued/2026-03-20_Βήτα Α.Ε_EXT-2.pdf",
    ]);
    expect(received).toHaveLength(3);
    expect(names).toContain("MISSING.txt");
    expect(names).toHaveLength(8);

    expect(zip.get("issued/2026-03-10_Acme_INV-1.pdf")!.toString()).toBe(
      "%PDF rendered invoice",
    );
    expect(zip.get("issued/2026-03-20_Alpha_EXT-1.pdf")!.toString()).toBe(
      "external 0",
    );
    const missing = zip.get("MISSING.txt")!.toString("utf8");
    expect(missing).toContain("Documents without a file");
    expect(missing).toContain("Received | 2026-03-15 | No File Ltd | S-4");
    expect(missing).not.toContain("Alpha");
  });

  it("never includes another org's documents or files", async () => {
    mockRenderers();
    const pkg = await newPackage(a, PERIOD, "failed");
    await buildPackage(a.orgId, pkg.id);
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    const zip = await zipOf(row.filePath!);
    const everything = [...zip.entries()]
      .map(([name, data]) => `${name}\n${data.toString()}`)
      .join("\n");
    expect(everything).not.toContain("Other Org");
    expect(everything).not.toContain("other org secret");
  });

  it("writes MISSING.txt in the creator's language", async () => {
    mockRenderers();
    await db.insert(userPreferences).values({ userId: b.userId, locale: "el" });
    await seedReceived(db, b.orgId, {
      contactName: "Χωρίς αρχείο",
      supplierInvoiceNumber: "G-1",
    });
    const pkg = await newPackage(b);
    await buildPackage(b.orgId, pkg.id);
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    const zip = await zipOf(row.filePath!);
    const text = zip.get("MISSING.txt")!.toString("utf8");
    expect(text).toContain("Έγγραφα χωρίς αρχείο");
    expect(text).toContain("Ληφθέντα | 2026-03-15 | Χωρίς αρχείο | G-1");
  });

  it("lists a stored file that is gone, and ignores keys outside the org", async () => {
    mockRenderers();
    const c = await seedOrgWithUser(db, "pkg-c");
    const gone = await seedReceived(db, c.orgId, {
      contactName: "Gone",
      supplierInvoiceNumber: "G-1",
    });
    await attachToExpense(db, gone.id, `${c.orgId}/expenses/gone.pdf`);
    const foreign = await seedReceived(db, c.orgId, {
      contactName: "Foreign",
      supplierInvoiceNumber: "F-1",
    });
    await attachToExpense(db, foreign.id, `${a.orgId}/expenses/exp-1.pdf`);
    const traversal = await seedReceived(db, c.orgId, {
      contactName: "Traversal",
      supplierInvoiceNumber: "T-1",
    });
    await attachToExpense(
      db,
      traversal.id,
      `${c.orgId}/../${a.orgId}/expenses/exp-1.pdf`,
    );
    const pkg = await newPackage(c);

    await buildPackage(c.orgId, pkg.id);

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.entryCount).toBe(0);
    expect(row.missingCount).toBe(3);
    const zip = await zipOf(row.filePath!);
    expect([...zip.keys()]).toEqual(["MISSING.txt"]);
    const text = zip.get("MISSING.txt")!.toString();
    for (const name of ["Gone", "Foreign", "Traversal"]) {
      expect(text).toContain(name);
    }
  });

  it("builds an empty ZIP for a month without documents", async () => {
    const pkg = await newPackage(a, "2025-01");
    const result = await buildPackage(a.orgId, pkg.id);
    expect(result).toMatchObject({ entryCount: 0, missingCount: 0 });
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect((await zipOf(row.filePath!)).size).toBe(0);
  });

  it("fails the build when a render fails and leaves no ZIP", async () => {
    renderInvoiceMock.mockReset().mockRejectedValue(new Error("pdf down"));
    renderCreditNoteMock.mockReset().mockResolvedValue(null);
    const pkg = await newPackage(a, PERIOD, "failed");

    await expect(buildPackage(a.orgId, pkg.id)).rejects.toThrow("pdf down");

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(["building", "failed"]).toContain(row.status);
    expect(row.filePath).toBeNull();
    await expect(
      stat(join(uploads, `${a.orgId}/packages/${pkg.id}.zip`)),
    ).rejects.toThrow();
  });

  it("refuses to build another org's package row", async () => {
    const pkg = await newPackage(b, "2024-05");
    await expect(buildPackage(a.orgId, pkg.id)).rejects.toThrow(
      "Accountant package not found",
    );
  });
});

describe("getMonthChecklist", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let other: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "check-a");
    other = await seedOrgWithUser(db, "check-b");

    await seedInvoice(db, org, { contactName: "Own" });
    await seedInvoice(db, org, {
      origin: "external",
      contactName: "NoFile",
      invoiceNumber: "EXT-9",
    });
    await seedCreditNote(db, org);
    await seedInvoice(db, org, { issueDate: "2026-05-01" });
    const received = await seedReceived(db, org.orgId, {
      contactName: "Has file",
    });
    await attachToExpense(db, received.id, `${org.orgId}/expenses/x.pdf`);
    await seedReceived(db, org.orgId, { contactName: "No receipt" });

    await seedInvoice(db, other, { origin: "external" });
    await seedReceived(db, other.orgId);
  });

  afterAll(async () => {
    await teardown();
  });

  it("counts documents, lists missing files and filters duplicate kinds", async () => {
    const checklist = await getMonthChecklist(org.orgId, PERIOD);

    expect(checklist.counts).toEqual({ issued: 3, received: 2, missing: 2 });
    expect(checklist.missing.map((m) => m.counterparty).sort()).toEqual([
      "No receipt",
      "NoFile",
    ]);
    const kinds = checklist.exceptions.map((e) => e.kind);
    expect(kinds).not.toContain("issued_missing_pdf");
    expect(kinds).not.toContain("expense_missing_receipt");
    expect(kinds).not.toContain("received_missing_pdf");
    expect(kinds).toContain("expense_missing_category");
  });

  it("returns nothing from another org", async () => {
    const checklist = await getMonthChecklist(other.orgId, "2026-06");
    expect(checklist.counts).toEqual({ issued: 0, received: 0, missing: 0 });
    expect(checklist.missing).toEqual([]);
  });
});
