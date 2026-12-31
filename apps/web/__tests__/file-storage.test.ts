import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const TEST_ORG = "test-org-fs";

describe("file-storage (local filesystem mode)", () => {
  beforeEach(() => {
    vi.stubEnv("S3_ENDPOINT", "");
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("getPresignedUrl returns null in local mode", async () => {
    const { getPresignedUrl } = await import("../lib/expenses/file-storage");
    const result = await getPresignedUrl("some/key");
    expect(result).toBeNull();
  });
});

describe("file-storage (S3 mode)", () => {
  const mockSend = vi.fn();

  beforeEach(() => {
    vi.stubEnv("S3_ENDPOINT", "http://minio:9000");
    vi.resetModules();

    vi.doMock("../lib/storage/s3-client", () => ({
      s3Client: { send: mockSend },
      BUCKET: "test-bucket",
    }));

    vi.doMock("@aws-sdk/s3-request-presigner", () => ({
      getSignedUrl: vi
        .fn()
        .mockResolvedValue("https://s3.example.com/signed-url"),
    }));

    mockSend.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("getFile downloads from S3", async () => {
    const content = Buffer.from("downloaded content");
    const mockStream = (async function* () {
      yield content;
    })();
    mockSend.mockResolvedValueOnce({ Body: mockStream });
    const { getFile } = await import("../lib/expenses/file-storage");

    const result = await getFile(`${TEST_ORG}/expenses/exp-001.pdf`);
    expect(result.toString()).toBe("downloaded content");
  });

  it("getPresignedUrl returns a URL in S3 mode", async () => {
    const { getPresignedUrl } = await import("../lib/expenses/file-storage");
    const url = await getPresignedUrl(`${TEST_ORG}/expenses/exp-001.pdf`);
    expect(url).toBe("https://s3.example.com/signed-url");
  });

  it("deleteTempFile is idempotent on missing keys (NoSuchKey)", async () => {
    // Match AWS SDK v3 errors by `name`; message matching false-positives on
    // unrelated errors containing "NotFound" or "NoSuchKey".
    const sdkErr = Object.assign(
      new Error("The specified key does not exist."),
      {
        name: "NoSuchKey",
        $metadata: { httpStatusCode: 404 },
      },
    );
    mockSend.mockRejectedValueOnce(sdkErr);
    const { deleteTempFile } = await import("../lib/expenses/file-storage");

    await expect(
      deleteTempFile(`${TEST_ORG}/expenses/tmp/nonexistent.pdf`),
    ).resolves.not.toThrow();
  });
});
