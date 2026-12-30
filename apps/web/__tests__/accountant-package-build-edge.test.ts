import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { Readable } from "stream";
import { tmpdir } from "os";
import { join } from "path";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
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

const { dbHolder, storageHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  // Replaces getFileStream for keys that start with "broken/" in the file.
  storageHolder: {
    brokenKeys: new Set<string>(),
    onRead: null as null | (() => Promise<void>),
    // Object storage can keep a cut-off upload as a complete object.
    keepCutOffUpload: false,
    // Cut-off uploads still running after buildPackage rejected.
    pending: [] as Promise<unknown>[],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing", () => ({
  renderInvoicePdf: vi.fn(async () => ({ pdf: Buffer.from("%PDF invoice") })),
  renderCreditNotePdf: vi.fn(async () => ({
    pdf: Buffer.from("%PDF credit note"),
  })),
}));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    putFileStream: async (key: string, stream: Readable) => {
      if (!storageHolder.keepCutOffUpload) {
        return actual.putFileStream(key, stream);
      }
      const upload = (async () => {
        await new Promise<void>((resolve) => {
          stream.on("data", () => undefined);
          stream.once("error", () => undefined);
          stream.once("close", () => resolve());
        });
        await actual.putFileStream(
          key,
          Readable.from([Buffer.from("cut off")]),
        );
      })();
      storageHolder.pending.push(upload);
      await upload;
    },
    getFileStream: async (key: string) => {
      await storageHolder.onRead?.();
      if (storageHolder.brokenKeys.has(key)) {
        let sent = false;
        return new Readable({
          read() {
            if (!sent) {
              sent = true;
              this.push(Buffer.from("partial"));
              return;
            }
            this.destroy(new Error("connection reset"));
          },
        });
      }
      return actual.getFileStream(key);
    },
  };
});

import { buildPackage, getMonthChecklist } from "@/lib/accountant-package";

const PERIOD = "2026-03";
// More than the 200-row cap that the documents list pages by.
const BIG_MONTH = 230;

describe("accountant package build, edge cases", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let uploads: string;
  const previousUploads = process.env.UPLOADS_DIR;
  const previousS3 = process.env.S3_ENDPOINT;

  async function build(org: { orgId: string; userId: string }) {
    const [pkg] = await db
      .insert(accountantPackages)
      .values({ orgId: org.orgId, createdBy: org.userId, period: PERIOD })
      .returning();
    return pkg;
  }

  async function zipBuffer(pkgId: string) {
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkgId));
    return readFile(join(uploads, row.filePath!));
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    uploads = await mkdtemp(join(tmpdir(), "acc-pkg-edge-"));
    process.env.UPLOADS_DIR = uploads;
    delete process.env.S3_ENDPOINT;
  });

  afterEach(() => {
    storageHolder.pending.length = 0;
  });

  afterAll(async () => {
    await teardown();
    await rm(uploads, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploads;
    if (previousS3 !== undefined) process.env.S3_ENDPOINT = previousS3;
  });

  it("contains every document of a month with more than 200", async () => {
    const org = await seedOrgWithUser(db, "edge-big");
    for (let i = 0; i < BIG_MONTH; i++) {
      const exp = await seedReceived(db, org.orgId, {
        contactName: `Supplier ${i}`,
        supplierInvoiceNumber: `N-${i}`,
        expenseDate: `2026-03-${String((i % 28) + 1).padStart(2, "0")}`,
      });
      const key = `${org.orgId}/expenses/big-${i}.pdf`;
      await writeUpload(uploads, key, `doc ${i}`);
      await attachToExpense(db, exp.id, key);
    }
    await seedInvoice(db, org, { invoiceNumber: "INV-BIG" });
    await seedCreditNote(db, org, { creditNoteNumber: "CN-BIG" });

    const checklist = await getMonthChecklist(org.orgId, PERIOD);
    expect(checklist.counts).toEqual({
      issued: 2,
      received: BIG_MONTH,
      missing: 0,
      unavailable: 0,
      unmatched: 0,
    });

    const pkg = await build(org);
    const result = await buildPackage(org.orgId, pkg.id);
    expect(result.entryCount).toBe(BIG_MONTH + 2);

    const zip = readZip(await zipBuffer(pkg.id));
    const received = [...zip.keys()].filter((n) => n.startsWith("received/"));
    expect(received).toHaveLength(BIG_MONTH);
    expect(new Set(received).size).toBe(BIG_MONTH);
    expect(zip.size).toBe(BIG_MONTH + 2);
    // The credit note is a separate file under issued/.
    expect([...zip.keys()].filter((n) => n.includes("CN-BIG"))).toHaveLength(1);
  }, 120_000);

  it("keeps two documents with the same file name, and marks Greek names as UTF-8", async () => {
    const org = await seedOrgWithUser(db, "edge-names");
    const first = await seedReceived(db, org.orgId, {
      contactName: "Προμηθευτής Α.Ε.",
      supplierInvoiceNumber: "Α-1",
    });
    const second = await seedReceived(db, org.orgId, {
      contactName: "Προμηθευτής Α.Ε.",
      supplierInvoiceNumber: "Α-1",
    });
    await writeUpload(uploads, `${org.orgId}/expenses/one.pdf`, "one");
    await writeUpload(uploads, `${org.orgId}/expenses/two.pdf`, "two");
    await writeUpload(uploads, `${org.orgId}/expenses/three.pdf`, "three");
    await attachToExpense(db, first.id, `${org.orgId}/expenses/one.pdf`);
    await attachToExpense(db, second.id, `${org.orgId}/expenses/two.pdf`);
    await attachToExpense(db, second.id, `${org.orgId}/expenses/three.pdf`);

    const pkg = await build(org);
    await buildPackage(org.orgId, pkg.id);
    const buffer = await zipBuffer(pkg.id);
    const zip = readZip(buffer);

    expect(zip.size).toBe(3);
    const contents = [...zip.values()].map((b) => b.toString()).sort();
    expect(contents).toEqual(["one", "three", "two"]);
    expect([...zip.keys()].sort()).toEqual([
      "received/2026-03-15_Προμηθευτής Α.Ε_Α-1-2.pdf",
      "received/2026-03-15_Προμηθευτής Α.Ε_Α-1-3.pdf",
      "received/2026-03-15_Προμηθευτής Α.Ε_Α-1.pdf",
    ]);

    // Every central-directory entry with a non-ASCII name must set the
    // UTF-8 flag (bit 11), or unzip tools show the names as mojibake.
    let pos = buffer.readUInt32LE(buffer.length - 22 + 16);
    let seen = 0;
    while (buffer.readUInt32LE(pos) === 0x02014b50) {
      const flags = buffer.readUInt16LE(pos + 8);
      const nameLength = buffer.readUInt16LE(pos + 28);
      const extra = buffer.readUInt16LE(pos + 30);
      const comment = buffer.readUInt16LE(pos + 32);
      expect(flags & 0x0800).toBe(0x0800);
      pos += 46 + nameLength + extra + comment;
      seen++;
    }
    expect(seen).toBe(3);
  });

  it("includes every file of an external invoice with several attachments", async () => {
    const org = await seedOrgWithUser(db, "edge-multi");
    const inv = await seedInvoice(db, org, {
      origin: "external",
      invoiceNumber: "E-1",
      contactName: "Multi",
    });
    for (const n of ["a", "b"]) {
      const key = `${org.orgId}/sources/multi-${n}.pdf`;
      await writeUpload(uploads, key, `file ${n}`);
      await attachToInvoice(db, inv.id, key);
    }
    const pkg = await build(org);
    await buildPackage(org.orgId, pkg.id);
    const zip = readZip(await zipBuffer(pkg.id));
    expect([...zip.values()].map((b) => b.toString()).sort()).toEqual([
      "file a",
      "file b",
    ]);
  });

  it("does nothing for a row that was given up before the job started", async () => {
    const org = await seedOrgWithUser(db, "edge-late-start");
    const pkg = await build(org);
    await db
      .update(accountantPackages)
      .set({ status: "failed" })
      .where(eq(accountantPackages.id, pkg.id));

    const result = await buildPackage(org.orgId, pkg.id);

    expect(result.entryCount).toBe(0);
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("failed");
    expect(row.filePath).toBeNull();
    await expect(
      stat(join(uploads, `${org.orgId}/packages/${pkg.id}.zip`)),
    ).rejects.toThrow();
  });

  it("leaves a row given up during the build failed and removes its ZIP", async () => {
    const org = await seedOrgWithUser(db, "edge-late-end");
    const exp = await seedReceived(db, org.orgId, {
      contactName: "Slow",
      supplierInvoiceNumber: "L-1",
    });
    const key = `${org.orgId}/expenses/slow.pdf`;
    await writeUpload(uploads, key, "slow");
    await attachToExpense(db, exp.id, key);
    const pkg = await build(org);
    // Give the row up while the job is reading its first file.
    storageHolder.onRead = async () => {
      await db
        .update(accountantPackages)
        .set({ status: "failed" })
        .where(eq(accountantPackages.id, pkg.id));
    };

    await buildPackage(org.orgId, pkg.id);
    storageHolder.onRead = null;

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("failed");
    expect(row.filePath).toBeNull();
    await expect(
      stat(join(uploads, `${org.orgId}/packages/${pkg.id}.zip`)),
    ).rejects.toThrow();
  });

  it("keeps the ZIP of a ready row when a second run of it finishes late", async () => {
    const org = await seedOrgWithUser(db, "edge-overlap");
    const exp = await seedReceived(db, org.orgId, {
      contactName: "Twice",
      supplierInvoiceNumber: "T-1",
    });
    const key = `${org.orgId}/expenses/twice.pdf`;
    await writeUpload(uploads, key, "twice");
    await attachToExpense(db, exp.id, key);
    const pkg = await build(org);

    // Two runs of the same row at once, as after a redelivered stalled job.
    await Promise.all([
      buildPackage(org.orgId, pkg.id),
      buildPackage(org.orgId, pkg.id),
    ]);

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("ready");
    expect((await stat(join(uploads, row.filePath!))).size).toBeGreaterThan(0);
  });

  it("does not touch another org's row", async () => {
    const mine = await seedOrgWithUser(db, "edge-iso-a");
    const theirs = await seedOrgWithUser(db, "edge-iso-b");
    const pkg = await build(theirs);
    await expect(buildPackage(mine.orgId, pkg.id)).rejects.toThrow();
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("building");
  });

  it("fails, and does not hang, when a stored file breaks half-way", async () => {
    const org = await seedOrgWithUser(db, "edge-broken");
    const exp = await seedReceived(db, org.orgId, {
      contactName: "Broken",
      supplierInvoiceNumber: "B-1",
    });
    const key = `${org.orgId}/expenses/broken.pdf`;
    await writeUpload(uploads, key, "irrelevant");
    await attachToExpense(db, exp.id, key);
    storageHolder.brokenKeys.add(key);

    const pkg = await build(org);
    await expect(buildPackage(org.orgId, pkg.id)).rejects.toThrow();

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.filePath).toBeNull();
    await expect(
      stat(join(uploads, `${org.orgId}/packages/${pkg.id}.zip`)),
    ).rejects.toThrow();
  }, 15_000);

  describe("when the storage keeps the upload of a failed build", () => {
    async function brokenMonth(slug: string) {
      const org = await seedOrgWithUser(db, slug);
      const exp = await seedReceived(db, org.orgId, {
        contactName: "Broken",
        supplierInvoiceNumber: "B-2",
      });
      const key = `${org.orgId}/expenses/${slug}.pdf`;
      await writeUpload(uploads, key, "irrelevant");
      await attachToExpense(db, exp.id, key);
      storageHolder.brokenKeys.add(key);
      return { org, pkg: await build(org) };
    }

    it("deletes the ZIP it just wrote", async () => {
      const { org, pkg } = await brokenMonth("edge-keep-fail");
      storageHolder.keepCutOffUpload = true;
      try {
        await expect(buildPackage(org.orgId, pkg.id)).rejects.toThrow();
      } finally {
        storageHolder.keepCutOffUpload = false;
      }
      // Let the late upload land, so a missing cleanup shows.
      await Promise.allSettled(storageHolder.pending);
      await expect(
        stat(join(uploads, `${org.orgId}/packages/${pkg.id}.zip`)),
      ).rejects.toThrow();
    }, 15_000);

    it("keeps the ZIP of a row that became ready meanwhile", async () => {
      const { org, pkg } = await brokenMonth("edge-keep-ready");
      const zipKey = `${org.orgId}/packages/${pkg.id}.zip`;
      storageHolder.keepCutOffUpload = true;
      storageHolder.onRead = async () => {
        storageHolder.onRead = null;
        await db
          .update(accountantPackages)
          .set({ status: "ready", filePath: zipKey })
          .where(eq(accountantPackages.id, pkg.id));
      };
      try {
        await expect(buildPackage(org.orgId, pkg.id)).rejects.toThrow();
      } finally {
        storageHolder.keepCutOffUpload = false;
        storageHolder.onRead = null;
      }
      expect((await stat(join(uploads, zipKey))).size).toBeGreaterThan(0);
    }, 15_000);
  });
});
