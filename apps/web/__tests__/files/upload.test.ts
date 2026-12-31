import { createHash } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { files } from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { asApp, createOrg } from "../books/writer-fixtures";

const storage = vi.hoisted(() => ({
  put: async (_key: string) => {},
}));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  putObject: (key: string) => storage.put(key),
}));

const { claimFile, confirmFile, uploadFile } = await import("@/lib/files");
const { FileGoneError } = await import("@/lib/books");

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

const scope =
  (orgId: string) =>
  <T>(fn: (tx: Db) => Promise<T>) =>
    asApp(db, orgId, fn);

const pdf = (text: string) => {
  const bytes = Buffer.from(`%PDF-1.4 ${text}`);
  return { bytes, mime: "application/pdf", ext: "pdf", name: `${text}.pdf` };
};
const facts = (text: string) => {
  const { bytes, ...rest } = pdf(text);
  return {
    ...rest,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
};
const rowsOf = (orgId: string, text: string) =>
  db
    .select()
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.sha256, facts(text).sha256)));

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
});
afterAll(() => teardown());
beforeEach(() => {
  storage.put = async () => {};
});

describe("upload of a file", () => {
  it("writes the row before the bytes, under a key of the row's id", async () => {
    let seen: (typeof files.$inferSelect)[] = [];
    storage.put = async () => {
      seen = await rowsOf(org, "first");
    };
    const { id, storageKey } = await uploadFile(scope(org), org, pdf("first"));
    expect(seen).toMatchObject([{ id, storageKey, storedAt: null }]);
    expect(storageKey).toBe(`${org}/files/${id}.pdf`);
    const [row] = await rowsOf(org, "first");
    expect(row.storedAt).toBeInstanceOf(Date);
  });

  it("leaves a row without stored_at when the put fails", async () => {
    storage.put = async () => {
      throw new Error("down");
    };
    await expect(uploadFile(scope(org), org, pdf("down"))).rejects.toThrow(
      "down",
    );
    expect(await rowsOf(org, "down")).toMatchObject([{ storedAt: null }]);
  });

  it("keeps one row for the same bytes and bumps last_used_at", async () => {
    const first = await uploadFile(scope(org), org, pdf("twice"));
    await db
      .update(files)
      .set({ lastUsedAt: new Date("2020-01-01") })
      .where(eq(files.id, first.id));
    const again = await uploadFile(scope(org), org, pdf("twice"));
    expect(again).toEqual(first);
    const rows = await rowsOf(org, "twice");
    expect(rows).toHaveLength(1);
    expect(rows[0].lastUsedAt.getFullYear()).toBeGreaterThan(2020);
  });

  it("gives another organisation's same bytes a row of their own", async () => {
    const mine = await uploadFile(scope(org), org, pdf("shared"));
    const theirs = await uploadFile(scope(other), other, pdf("shared"));
    expect(theirs.id).not.toBe(mine.id);
    expect(theirs.storageKey.startsWith(`${other}/files/`)).toBe(true);
  });

  it("keeps the base name only", async () => {
    await uploadFile(scope(org), org, {
      ...pdf("path"),
      name: "C:\\scans\\path.pdf",
    });
    expect(await rowsOf(org, "path")).toMatchObject([
      { originalName: "path.pdf" },
    ]);
  });

  it("refuses a confirm with another key", async () => {
    const claimed = await scope(org)((tx) => claimFile(tx, org, facts("key")));
    await expect(
      scope(org)((tx) =>
        confirmFile(tx, org, {
          fileId: claimed.id,
          storageKey: `${org}/files/other.pdf`,
        }),
      ),
    ).rejects.toBeInstanceOf(FileGoneError);
  });

  it("gives bytes that were deleted and uploaded again another key", async () => {
    const first = await uploadFile(scope(org), org, pdf("again"));
    await db.delete(files).where(eq(files.id, first.id));
    const second = await uploadFile(scope(org), org, pdf("again"));
    expect(second.storageKey).not.toBe(first.storageKey);
  });
});
