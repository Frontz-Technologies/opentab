import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments, inboundDocuments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import { checkReceiptFile } from "@/lib/expenses/file-checks";

const { dbHolder, getSessionMock, storeMock, deleteMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  storeMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeExpenseFile: storeMock,
  deleteStoredFile: deleteMock,
}));

import {
  addExpenseFile,
  removeExpenseFile,
} from "@/app/(app)/expenses/edit-actions";

const pdf = (tag: string) => Buffer.from(`%PDF-1.4 ${tag}`);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png body"),
]);
const formWith = (bytes: Buffer, name = "receipt.pdf") => {
  const fd = new FormData();
  fd.set("file", new File([new Uint8Array(bytes)], name));
  return fd;
};

describe("receipt file checks", () => {
  it("reads the type from the bytes, not the name", () => {
    expect(checkReceiptFile(pdf("a"))).toMatchObject({ ok: true, ext: "pdf" });
    expect(checkReceiptFile(png)).toMatchObject({ ok: true, ext: "png" });
    expect(
      checkReceiptFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    ).toMatchObject({ ok: true, ext: "jpg" });
    const webp = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.from([0, 0, 0, 0]),
      Buffer.from("WEBPVP8 "),
    ]);
    expect(checkReceiptFile(webp)).toMatchObject({ ok: true, ext: "webp" });
    expect(checkReceiptFile(Buffer.from("MZ\x90\x00 an exe"))).toEqual({
      ok: false,
      code: "type",
    });
    expect(checkReceiptFile(Buffer.from("<html>%PDF-</html>"))).toEqual({
      ok: false,
      code: "type",
    });
    expect(checkReceiptFile(Buffer.alloc(0))).toEqual({
      ok: false,
      code: "empty",
    });
  });

  it("caps the size at 10 MiB", () => {
    const limit = 10 * 1024 * 1024;
    const body = (n: number) =>
      Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(n - 5)]);
    expect(checkReceiptFile(body(limit)).ok).toBe(true);
    expect(checkReceiptFile(body(limit + 1))).toEqual({
      ok: false,
      code: "tooLarge",
    });
  });
});

describe("expense files", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  const session = (role = "owner", org = orgId) => ({
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: org, defaultCurrency: "EUR", countryCode: "GR" },
  });
  const filesOf = (expenseId: string) =>
    dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "exp-files");
    otherOrgId = await seedOrg(ctx.db, "exp-files-other");
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    getSessionMock.mockResolvedValue(session());
    storeMock.mockReset();
    deleteMock.mockReset();
    storeMock.mockImplementation(
      async (org: string, exp: string, id: string, _b: Buffer, ext: string) =>
        `${org}/expenses/${exp}/${id}.${ext}`,
    );
    deleteMock.mockResolvedValue(undefined);
  });

  it("adds a file, stores the hash and the detected type, and keeps two files apart", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    expect(
      await addExpenseFile(e.id, formWith(pdf("one"), "../x\\one.pdf")),
    ).toEqual({
      success: true,
    });
    expect(await addExpenseFile(e.id, formWith(png, "photo.heic"))).toEqual({
      success: true,
    });
    const rows = await filesOf(e.id);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.filePath)).size).toBe(2);
    const first = rows.find((r) => r.mimeType === "application/pdf")!;
    expect(first.fileName).toBe("one.pdf");
    expect(first.fileHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.provenance).toBe("manual");
    expect(first.filePath).toMatch(new RegExp(`^${orgId}/expenses/${e.id}/`));
    expect(rows.find((r) => r.mimeType === "image/png")!.filePath).toMatch(
      /\.png$/,
    );
  });

  it("refuses empty, fake-typed and oversized files and stores nothing", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    expect(await addExpenseFile(e.id, formWith(Buffer.alloc(0)))).toEqual({
      success: false,
      error: "empty",
    });
    expect(
      await addExpenseFile(
        e.id,
        formWith(Buffer.from("MZ not a pdf"), "a.pdf"),
      ),
    ).toEqual({ success: false, error: "type" });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.pdf");
    const fd = new FormData();
    fd.set("file", big);
    expect(await addExpenseFile(e.id, fd)).toEqual({
      success: false,
      error: "tooLarge",
    });
    expect(storeMock).not.toHaveBeenCalled();
    expect(await filesOf(e.id)).toHaveLength(0);
  });

  it("refuses the same bytes twice, here and on another expense or document, and deletes the stored copy", async () => {
    const a = await seedExpense(dbHolder.current, orgId);
    const b = await seedExpense(dbHolder.current, orgId);
    const bytes = pdf("same");
    await addExpenseFile(a.id, formWith(bytes));
    expect(await addExpenseFile(a.id, formWith(bytes))).toEqual({
      success: false,
      error: "alreadyAttached",
    });
    // The refusal names the expense that holds the file, in the caller's org.
    expect(await addExpenseFile(b.id, formWith(bytes))).toEqual({
      success: false,
      error: "usedElsewhere",
      expenseId: a.id,
    });
    expect(deleteMock).toHaveBeenCalledTimes(2);

    const doc = pdf("doc");
    const { createHash } = await import("crypto");
    await dbHolder.current.insert(inboundDocuments).values({
      direction: "purchase",
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      externalRef: `F-${b.id}`,
      contentSha256: createHash("sha256").update(doc).digest("hex"),
    });
    expect(await addExpenseFile(b.id, formWith(doc))).toEqual({
      success: false,
      error: "usedElsewhere",
    });
    expect(await filesOf(b.id)).toHaveLength(0);
  });

  it("refuses an 11th file", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    for (let i = 0; i < 10; i++) {
      expect((await addExpenseFile(e.id, formWith(pdf(`n${i}`)))).success).toBe(
        true,
      );
    }
    expect(await addExpenseFile(e.id, formWith(pdf("n10")))).toEqual({
      success: false,
      error: "tooMany",
    });
    expect(await filesOf(e.id)).toHaveLength(10);
  });

  it("removes a file, deletes its bytes, and a second remove finds nothing", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    await addExpenseFile(e.id, formWith(pdf("rm")));
    const [row] = await filesOf(e.id);
    expect(await removeExpenseFile(e.id, row.id)).toEqual({ success: true });
    expect(deleteMock).toHaveBeenCalledWith(row.filePath);
    expect(await filesOf(e.id)).toHaveLength(0);
    expect(await removeExpenseFile(e.id, row.id)).toEqual({
      success: false,
      error: "notFound",
    });
  });

  it("never deletes under sources/ or a path another row holds", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const other = await seedExpense(dbHolder.current, orgId);
    const sourceKey = `${orgId}/sources/${"a".repeat(64)}.pdf`;
    const [src] = await dbHolder.current
      .insert(expenseAttachments)
      .values({
        expenseId: e.id,
        filePath: sourceKey,
        fileName: "src.pdf",
        mimeType: "application/pdf",
        fileSize: 5,
        fileHash: "a".repeat(64),
        provenance: "original",
      })
      .returning();
    expect(await removeExpenseFile(e.id, src.id)).toEqual({ success: true });

    const sharedKey = `${orgId}/expenses/${other.id}/shared.pdf`;
    const mk = (expenseId: string, hash: string) =>
      dbHolder.current
        .insert(expenseAttachments)
        .values({
          expenseId,
          filePath: sharedKey,
          fileName: "s.pdf",
          mimeType: "application/pdf",
          fileSize: 5,
          fileHash: hash,
        })
        .returning();
    const [one] = await mk(e.id, "b".repeat(64));
    await mk(other.id, "c".repeat(64));
    expect(await removeExpenseFile(e.id, one.id)).toEqual({ success: true });
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("gives not found for another org, an unknown id and a bad id", async () => {
    const e = await seedExpense(dbHolder.current, otherOrgId);
    await addExpenseFile(e.id, formWith(pdf("x")));
    expect(await filesOf(e.id)).toHaveLength(0);
    for (const id of [e.id, "00000000-0000-4000-8000-000000000000", "nope"]) {
      expect(await addExpenseFile(id, formWith(pdf("y")))).toEqual({
        success: false,
        error: "notFound",
      });
    }
    getSessionMock.mockResolvedValue(session("owner", otherOrgId));
    await addExpenseFile(e.id, formWith(pdf("z")));
    const [row] = await filesOf(e.id);
    getSessionMock.mockResolvedValue(session());
    expect(await removeExpenseFile(e.id, row.id)).toEqual({
      success: false,
      error: "notFound",
    });
    expect(await filesOf(e.id)).toHaveLength(1);
  });

  it("refuses an accountant", async () => {
    getSessionMock.mockResolvedValue(session("accountant"));
    const e = await seedExpense(dbHolder.current, orgId);
    expect(await addExpenseFile(e.id, formWith(pdf("acc")))).toEqual({
      success: false,
      error: "forbidden",
    });
    expect(await removeExpenseFile(e.id, e.id)).toEqual({
      success: false,
      error: "forbidden",
    });
  });
});
