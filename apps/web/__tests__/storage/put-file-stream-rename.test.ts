import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";

// Windows can refuse a rename for a moment, which Linux never does, so the
// rename is replaced here to fail on purpose.
const { renameMock } = vi.hoisted(() => ({ renameMock: vi.fn() }));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  renameMock.mockImplementation(actual.rename);
  return { ...actual, rename: renameMock };
});

import { putFileStream } from "@/lib/storage";

function failure(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: rename refused`), { code });
}

describe("putFileStream, rename that Windows refuses", () => {
  let uploads: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    uploads = await mkdtemp(join(tmpdir(), "put-stream-rename-"));
    vi.stubEnv("UPLOADS_DIR", uploads);
    vi.stubEnv("S3_ENDPOINT", "");
    const actual =
      await vi.importActual<typeof import("fs/promises")>("fs/promises");
    renameMock.mockReset();
    renameMock.mockImplementation(actual.rename);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(uploads, { recursive: true, force: true });
  });

  async function put(key: string) {
    const done = putFileStream(key, Readable.from([Buffer.from("zip")]));
    // The waits start only after the temp file is written, so advance the
    // clock until the call has settled.
    let finished = false;
    const settled = done.then(
      () => null,
      (err: unknown) => err,
    );
    void settled.then(() => (finished = true));
    while (!finished) await vi.advanceTimersByTimeAsync(200);
    return settled;
  }

  it("stores the file after two EPERM refusals and leaves no temp file", async () => {
    const actual =
      await vi.importActual<typeof import("fs/promises")>("fs/promises");
    renameMock
      .mockRejectedValueOnce(failure("EPERM"))
      .mockRejectedValueOnce(failure("EPERM"))
      .mockImplementation(actual.rename);

    expect(await put("org/a.zip")).toBeNull();

    expect(renameMock).toHaveBeenCalledTimes(3);
    expect(await readFile(join(uploads, "org", "a.zip"), "utf8")).toBe("zip");
    expect(await readdir(join(uploads, "org"))).toEqual(["a.zip"]);
  });

  it("throws the original EPERM after 6 attempts and removes the temp file", async () => {
    renameMock.mockRejectedValue(failure("EPERM"));

    const err = await put("org/b.zip");

    expect(err).toMatchObject({ code: "EPERM" });
    expect(renameMock).toHaveBeenCalledTimes(6);
    expect(await readdir(join(uploads, "org"))).toEqual([]);
  });

  it("fails at the first attempt on any other error", async () => {
    renameMock.mockRejectedValue(failure("ENOENT"));

    const err = await put("org/c.zip");

    expect(err).toMatchObject({ code: "ENOENT" });
    expect(renameMock).toHaveBeenCalledTimes(1);
    expect(await readdir(join(uploads, "org"))).toEqual([]);
  });
});
