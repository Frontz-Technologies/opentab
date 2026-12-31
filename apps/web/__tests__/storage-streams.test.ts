import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { isMissingFileError } from "../lib/expenses/file-storage";

async function collect(stream: AsyncIterable<Buffer | string>) {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

describe("storage streams (local backend)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "streams-"));
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("UPLOADS_DIR", dir);
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips a stream through nested keys", async () => {
    const { putFileStream, getFileStream } =
      await import("../lib/storage/streams");
    await putFileStream("org/a/b.bin", Readable.from([Buffer.from("hello ")]));
    expect((await readFile(join(dir, "org/a/b.bin"))).toString()).toBe(
      "hello ",
    );
    const out = await collect(await getFileStream("org/a/b.bin"));
    expect(out.toString()).toBe("hello ");
  });

  it("missing key rejects with an error isMissingFileError recognises", async () => {
    const { getFileStream } = await import("../lib/storage/streams");
    const err = await getFileStream("nope/missing.bin").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(isMissingFileError(err)).toBe(true);
  });

  it("rejects keys that escape UPLOADS_DIR", async () => {
    const { putFileStream, getFileStream } =
      await import("../lib/storage/streams");
    await expect(getFileStream("../outside.bin")).rejects.toThrow(
      "Invalid storage key",
    );
    await expect(
      putFileStream("a/../../outside.bin", Readable.from(["x"])),
    ).rejects.toThrow("Invalid storage key");
    await expect(getFileStream("/etc/passwd")).rejects.toThrow(
      "Invalid storage key",
    );
  });

  it("a failed source stream leaves no final or temp file and keeps the old file", async () => {
    const { putFileStream } = await import("../lib/storage/streams");
    await mkdir(join(dir, "org"), { recursive: true });
    await writeFile(join(dir, "org/f.bin"), "old");
    const failing = new Readable({
      read() {
        this.push("partial");
        this.destroy(new Error("source broke"));
      },
    });
    await expect(putFileStream("org/f.bin", failing)).rejects.toThrow(
      "source broke",
    );
    expect(await readdir(join(dir, "org"))).toEqual(["f.bin"]);
    expect((await readFile(join(dir, "org/f.bin"))).toString()).toBe("old");

    const failing2 = new Readable({
      read() {
        this.destroy(new Error("again"));
      },
    });
    await expect(putFileStream("org/new.bin", failing2)).rejects.toThrow();
    expect(await readdir(join(dir, "org"))).toEqual(["f.bin"]);
  });
});

describe("storage streams (S3 backend)", () => {
  const send = vi.fn();
  const done = vi.fn();
  const UploadCtor = vi.fn();

  beforeEach(() => {
    vi.stubEnv("S3_ENDPOINT", "http://minio:9000");
    vi.resetModules();
    send.mockReset();
    done.mockReset().mockResolvedValue({});
    UploadCtor.mockReset();
    vi.doMock("../lib/storage/s3-client", () => ({
      s3Client: { send },
      s3BrowserClient: { send },
      BUCKET: "test-bucket",
    }));
    vi.doMock("@aws-sdk/lib-storage", () => ({
      Upload: class {
        constructor(opts: unknown) {
          UploadCtor(opts);
        }
        done = done;
      },
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("../lib/storage/s3-client");
    vi.doUnmock("@aws-sdk/lib-storage");
  });

  it("putFileStream uploads the stream with bucket and key", async () => {
    const { putFileStream } = await import("../lib/storage/streams");
    const body = Readable.from(["abc"]);
    await putFileStream("org/x.pdf", body);
    expect(UploadCtor).toHaveBeenCalledOnce();
    const opts = UploadCtor.mock.calls[0][0];
    expect(opts.client).toEqual({ send });
    expect(opts.params).toEqual({
      Bucket: "test-bucket",
      Key: "org/x.pdf",
      Body: body,
    });
    expect(done).toHaveBeenCalledOnce();
  });

  it("putFileStream propagates upload failure", async () => {
    done.mockRejectedValue(new Error("s3 down"));
    const { putFileStream } = await import("../lib/storage/streams");
    await expect(putFileStream("k", Readable.from(["a"]))).rejects.toThrow(
      "s3 down",
    );
  });

  it("getFileStream returns the object body stream unbuffered", async () => {
    const body = Readable.from([Buffer.from("payload")]);
    send.mockResolvedValueOnce({ Body: body });
    const { getFileStream } = await import("../lib/storage/streams");
    const stream = await getFileStream("org/x.pdf");
    expect(stream).toBe(body);
    expect(send.mock.calls[0][0].input).toEqual({
      Bucket: "test-bucket",
      Key: "org/x.pdf",
    });
  });

  it("getFileStream rejects with an error isMissingFileError recognises when S3 reports NoSuchKey", async () => {
    const notFound = Object.assign(new Error("nope"), { name: "NoSuchKey" });
    send.mockRejectedValueOnce(notFound);
    const { getFileStream } = await import("../lib/storage/streams");
    const err = await getFileStream("gone").catch((e) => e);
    expect(isMissingFileError(err)).toBe(true);
  });
});
