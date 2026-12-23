import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

// Real lib-storage Upload against a recording S3 client; only the processes
// are fake, so we see which S3 commands a failed dump would cause.
const { spawnMock, sent, procs } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  sent: [] as string[],
  procs: [] as FakeProc[],
}));

type FakeProc = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

vi.mock("node:child_process", () => ({ spawn: spawnMock, execFile: vi.fn() }));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  class RecordingS3Client extends actual.S3Client {
    // @ts-expect-error record instead of calling S3
    async send(command: { constructor: { name: string } }) {
      sent.push(command.constructor.name);
      return { UploadId: "u1", ETag: '"e"' };
    }
  }
  return { ...actual, S3Client: RecordingS3Client };
});

import { processBackup } from "../../lib/jobs/processors/backup";

function fakeProc(): FakeProc {
  const proc = new EventEmitter() as FakeProc;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = new PassThrough();
  proc.kill = vi.fn();
  return proc;
}

/** Spawn order: age validator, pg_dump, age. */
function run(opts: {
  bytes: number;
  dumpExit: number;
  ageExit: number;
  ageMissing?: boolean;
}) {
  let call = 0;
  spawnMock.mockImplementation(() => {
    const proc = fakeProc();
    const index = call++;
    procs.push(proc);
    setImmediate(() => {
      if (index === 0) return proc.emit("close", 0);
      if (index === 1) {
        proc.stdout.end();
        setTimeout(() => proc.emit("close", opts.dumpExit), 20);
      } else {
        proc.stdout.end(Buffer.alloc(opts.bytes, 1));
        if (opts.ageMissing) {
          return proc.emit("error", new Error("ENOENT"));
        }
        setTimeout(() => proc.emit("close", opts.ageExit), 20);
      }
    });
    return proc;
  });
  return processBackup({ data: {} } as never);
}

const SMALL = 1024;
const MULTIPART = 11 * 1024 * 1024;

describe("backup upload when the dump fails", () => {
  beforeEach(() => {
    sent.length = 0;
    procs.length = 0;
    spawnMock.mockReset();
    process.env.DATABASE_URL = "postgres://u:p@h:5432/d";
    delete process.env.SYSTEM_DATABASE_URL;
    delete process.env.BACKUP_MODE;
    process.env.BACKUP_S3_BUCKET = "b";
    process.env.BACKUP_S3_REGION = "r";
    process.env.BACKUP_S3_ENDPOINT = "https://s3.example.com";
    process.env.BACKUP_S3_ACCESS_KEY = "k";
    process.env.BACKUP_S3_SECRET_KEY = "s";
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xyz";
  });

  it.each([
    ["single PUT", SMALL],
    ["multipart", MULTIPART],
  ])("%s: pg_dump exits 1 after writing data, no object", async (_n, bytes) => {
    await expect(run({ bytes, dumpExit: 1, ageExit: 0 })).rejects.toThrow(
      "pg_dump exited with 1",
    );
    expect(sent).not.toContain("PutObjectCommand");
    expect(sent).not.toContain("CompleteMultipartUploadCommand");
    if (sent.includes("CreateMultipartUploadCommand")) {
      expect(sent).toContain("AbortMultipartUploadCommand");
    }
  });

  it("age exits 1: no object and the other process is killed", async () => {
    await expect(
      run({ bytes: MULTIPART, dumpExit: 0, ageExit: 1 }),
    ).rejects.toThrow("age exited with 1");
    expect(sent).not.toContain("CompleteMultipartUploadCommand");
    expect(procs[1].kill).toHaveBeenCalled();
  });

  it("age cannot be spawned: no object, spawn error reported", async () => {
    await expect(
      run({ bytes: SMALL, dumpExit: 0, ageExit: 0, ageMissing: true }),
    ).rejects.toThrow("failed to spawn age");
    expect(sent).not.toContain("PutObjectCommand");
  });

  it.each([
    ["single PUT", SMALL, "PutObjectCommand"],
    ["multipart", MULTIPART, "CompleteMultipartUploadCommand"],
  ])("%s: both exit 0, the object is stored", async (_n, bytes, command) => {
    await run({ bytes, dumpExit: 0, ageExit: 0 });
    expect(sent).toContain(command);
    expect(sent).not.toContain("AbortMultipartUploadCommand");
  });
});
