import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const TEST_ORG = "test-org-src";

describe("storeSourceFile", () => {
  const content = Buffer.from("source document bytes");
  const sha = createHash("sha256").update(content).digest("hex");
  const mockSend = vi.fn();
  let uploadsDir: string;

  beforeEach(async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), "opentab-sources-"));
    vi.stubEnv("UPLOADS_DIR", uploadsDir);
    vi.resetModules();
    mockSend.mockReset();
    vi.doMock("../lib/storage/s3-client", () => ({
      s3Client: { send: mockSend },
      BUCKET: "test-bucket",
    }));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(uploadsDir, { recursive: true, force: true });
  });

  it("writes <orgId>/sources/<sha256>.<ext> on the local backend", async () => {
    vi.stubEnv("S3_ENDPOINT", "");
    const { storeSourceFile } = await import("../lib/expenses/file-storage");

    const key = await storeSourceFile(TEST_ORG, sha, content, "Invoice.PDF");

    expect(key).toBe(`${TEST_ORG}/sources/${sha}.pdf`);
    const onDisk = await readFile(
      join(uploadsDir, TEST_ORG, "sources", `${sha}.pdf`),
    );
    expect(onDisk.equals(content)).toBe(true);
  });

  it("writes the same key to S3 on the S3 backend", async () => {
    vi.stubEnv("S3_ENDPOINT", "http://minio:9000");
    mockSend.mockResolvedValue({});
    const { storeSourceFile } = await import("../lib/expenses/file-storage");

    const key = await storeSourceFile(TEST_ORG, sha, content, "invoice.pdf");

    expect(key).toBe(`${TEST_ORG}/sources/${sha}.pdf`);
    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockSend.mock.calls[0][0].input).toMatchObject({
      Bucket: "test-bucket",
      Key: key,
    });
  });

  it.each(["short", "A".repeat(64), "g".repeat(64), `${sha}x`, ""])(
    "rejects a malformed hash (%s)",
    async (bad) => {
      vi.stubEnv("S3_ENDPOINT", "");
      const { storeSourceFile } = await import("../lib/expenses/file-storage");
      await expect(
        storeSourceFile(TEST_ORG, bad, content, "a.pdf"),
      ).rejects.toThrow("sha256");
    },
  );

  it("rejects a hash that does not match the content", async () => {
    vi.stubEnv("S3_ENDPOINT", "");
    const { storeSourceFile } = await import("../lib/expenses/file-storage");
    await expect(
      storeSourceFile(TEST_ORG, "a".repeat(64), content, "a.pdf"),
    ).rejects.toThrow("does not match");
  });

  it.each([
    ["scan", "bin"],
    ["a.tar.gz", "gz"],
    ["x.p/../df", "bin"],
    ["x.verylongextension", "bin"],
    ["x.p d", "bin"],
    ["x.", "bin"],
  ])("sanitises the extension of %s to %s", async (name, ext) => {
    vi.stubEnv("S3_ENDPOINT", "");
    const { storeSourceFile } = await import("../lib/expenses/file-storage");
    const key = await storeSourceFile(TEST_ORG, sha, content, name);
    expect(key).toBe(`${TEST_ORG}/sources/${sha}.${ext}`);
  });

  it("is idempotent: the same bytes map to the same key", async () => {
    vi.stubEnv("S3_ENDPOINT", "");
    const { storeSourceFile } = await import("../lib/expenses/file-storage");
    const first = await storeSourceFile(TEST_ORG, sha, content, "a.pdf");
    const second = await storeSourceFile(TEST_ORG, sha, content, "other.pdf");
    expect(second).toBe(first);
  });
});

describe("deleteSourceFile", () => {
  const ORG = "test-org-del";
  const content = Buffer.from("old file bytes");
  const sha = createHash("sha256").update(content).digest("hex");
  let uploadsDir: string;

  beforeEach(async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), "opentab-sources-del-"));
    vi.stubEnv("UPLOADS_DIR", uploadsDir);
    vi.stubEnv("S3_ENDPOINT", "");
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(uploadsDir, { recursive: true, force: true });
  });

  it("removes the organisation's own source file, and a missing one is not an error", async () => {
    const { storeSourceFile, deleteSourceFile } =
      await import("../lib/expenses/file-storage");
    const key = await storeSourceFile(ORG, sha, content, "a.pdf");
    await deleteSourceFile(ORG, key);
    await expect(
      readFile(join(uploadsDir, ORG, "sources", `${sha}.pdf`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(deleteSourceFile(ORG, key)).resolves.toBeUndefined();
  });

  it.each([
    ["another organisation's folder", "other-org/sources/x.pdf"],
    ["the organisation's expense folder", `${ORG}/expenses/x.pdf`],
    ["a path that climbs out", `${ORG}/sources/../../other-org/sources/x.pdf`],
    ["a bare name", "x.pdf"],
  ])("refuses a key in %s and touches nothing", async (_label, key) => {
    const { storeSourceFile, deleteSourceFile } =
      await import("../lib/expenses/file-storage");
    const own = await storeSourceFile(ORG, sha, content, "a.pdf");
    await expect(deleteSourceFile(ORG, key)).rejects.toThrow(
      "not in the organisation's folder",
    );
    const still = await readFile(join(uploadsDir, own));
    expect(still.equals(content)).toBe(true);
  });
});
