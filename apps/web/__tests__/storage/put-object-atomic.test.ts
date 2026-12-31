import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

// A write that dies half way (full disk) is made by replacing writeFile.
const { writeFileMock } = vi.hoisted(() => ({ writeFileMock: vi.fn() }));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  writeFileMock.mockImplementation(actual.writeFile);
  return { ...actual, writeFile: writeFileMock };
});

import { putObject } from "@/lib/storage";

const ORG = "11111111-1111-4111-8111-111111111111";
vi.mock("@/lib/storage/demo-org", () => ({
  isDemoOrganisation: async () => false,
}));

describe("putObject on local disk", () => {
  let uploads: string;

  beforeEach(async () => {
    uploads = await mkdtemp(join(tmpdir(), "put-object-"));
    vi.stubEnv("UPLOADS_DIR", uploads);
    vi.stubEnv("S3_ENDPOINT", "");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(uploads, { recursive: true, force: true });
  });

  it("keeps the first bytes and no temporary file when a second put fails", async () => {
    const key = `${ORG}/files/a.pdf`;
    await putObject(key, Buffer.from("first bytes"));
    const actual =
      await vi.importActual<typeof import("fs/promises")>("fs/promises");
    writeFileMock.mockImplementationOnce(async (path: string) => {
      await actual.writeFile(path, "fir");
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    });

    await expect(putObject(key, Buffer.from("first bytes"))).rejects.toThrow(
      "ENOSPC",
    );

    expect(await readFile(join(uploads, key), "utf8")).toBe("first bytes");
    expect(await readdir(join(uploads, ORG, "files"))).toEqual(["a.pdf"]);
  });
});
