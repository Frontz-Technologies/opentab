import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";

type SpawnHandlers = {
  closeCode?: number | null;
  emitError?: Error;
  // For the age validator (first spawn call) — same shape as a real run
  validatorCloseCode?: number | null;
  validatorEmitError?: Error;
  validatorStderr?: string;
  // The dump never ends by itself; it ends when it is killed.
  dumpHangs?: boolean;
};

const { uploadDoneMock, spawnMock, S3ClientMock, UploadMock, handlers } =
  vi.hoisted(() => {
    const handlers: SpawnHandlers = {};

    const makeProc = (kind: "validator" | "dump" | "age") => {
      const proc = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter & {
          pipe: (dst: unknown) => void;
          on: EventEmitter["on"];
        };
        stderr: EventEmitter;
        stdin: EventEmitter & { end: () => void };
      };
      const stdout = new EventEmitter() as EventEmitter & {
        pipe: (dst: unknown) => void;
      };
      (stdout as unknown as { pipe: (dst: unknown) => void }).pipe = vi.fn();
      const stderr = new EventEmitter();
      const stdin = new EventEmitter() as EventEmitter & { end: () => void };
      stdin.end = vi.fn();
      proc.stdout = stdout as typeof proc.stdout;
      proc.stderr = stderr;
      proc.stdin = stdin;

      // Decide outcome based on kind + handlers
      let emitError: Error | undefined;
      let closeCode: number | null | undefined;
      if (kind === "validator") {
        emitError = handlers.validatorEmitError;
        closeCode =
          handlers.validatorCloseCode === undefined
            ? 0
            : handlers.validatorCloseCode;
      } else {
        closeCode = 0;
      }

      (proc as unknown as { kill: unknown }).kill = vi.fn(() => {
        proc.emit("close", null);
      });
      // Schedule async emission so listeners attach first.
      setImmediate(() => {
        if (kind === "dump" && handlers.dumpHangs) return;
        if (kind === "validator" && handlers.validatorStderr) {
          proc.stderr.emit("data", Buffer.from(handlers.validatorStderr));
        }
        if (emitError) {
          proc.emit("error", emitError);
          return;
        }
        proc.emit("close", closeCode);
      });

      return proc;
    };

    let callCount = 0;
    const spawnMock = vi.fn(() => {
      const kind =
        callCount === 0 ? "validator" : callCount === 1 ? "dump" : "age";
      callCount += 1;
      return makeProc(kind);
    });
    // Reset call counter when handlers are reset between tests.
    (spawnMock as unknown as { __reset: () => void }).__reset = () => {
      callCount = 0;
    };

    const uploadDoneMock = vi.fn().mockResolvedValue({});
    const UploadMock = vi.fn(function (this: unknown, params: unknown) {
      (this as { params: unknown }).params = params;
      (this as { done: typeof uploadDoneMock }).done = uploadDoneMock;
      (this as { abort: () => void }).abort = vi.fn();
    }) as unknown as new (...args: unknown[]) => unknown;

    const S3ClientMock = vi.fn(function () {
      return { destroy: vi.fn() };
    });

    return { uploadDoneMock, spawnMock, S3ClientMock, UploadMock, handlers };
  });

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
  execFile: vi.fn(),
}));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: S3ClientMock,
}));
vi.mock("@aws-sdk/lib-storage", () => ({
  Upload: UploadMock,
}));

const { combinedMock } = vi.hoisted(() => ({
  combinedMock: vi.fn(),
}));
vi.mock("../../lib/jobs/backup/combined", () => ({
  processCombinedBackup: combinedMock,
}));

import { processBackup } from "../../lib/jobs/processors/backup";

type Call = [string, string[], { env: Record<string, string> }];
const dumpCall = () =>
  (spawnMock.mock.calls as unknown as Call[]).find((c) => c[0] === "pg_dump")!;
// Combined mode starts pg_dump from inside the callback it hands to the runner.
async function combinedDump() {
  combinedMock.mockImplementationOnce(
    async (write: (d: string, snapshot: string) => Promise<void>) => {
      await write("/tmp/dump.age", "00000003-1").catch(() => {});
      return { key: "k" };
    },
  );
  process.env.BACKUP_MODE = "combined";
  await processBackup({ data: {} } as never);
  return dumpCall();
}

describe("nightly backup job", () => {
  beforeEach(() => {
    uploadDoneMock.mockClear();
    spawnMock.mockClear();
    (spawnMock as unknown as { __reset: () => void }).__reset();
    for (const k of Object.keys(handlers))
      delete (handlers as Record<string, unknown>)[k];
    process.env.DATABASE_URL = "postgres://u:p@h:5432/d";
    delete process.env.SYSTEM_DATABASE_URL;
    delete process.env.BACKUP_DATABASE_URL;
    delete process.env.BACKUP_MODE;
    combinedMock.mockReset();
    process.env.BACKUP_S3_BUCKET = "test-bucket";
    process.env.BACKUP_S3_REGION = "test-region";
    process.env.BACKUP_S3_ENDPOINT = "https://s3.example.com";
    process.env.BACKUP_S3_ACCESS_KEY = "k";
    process.env.BACKUP_S3_SECRET_KEY = "s";
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xyz";
  });

  it("uploads a backup with timestamped key (date + time, UTC)", async () => {
    const result = await processBackup({ data: {} } as never);
    expect(uploadDoneMock).toHaveBeenCalledOnce();
    expect(UploadMock).toHaveBeenCalledOnce();
    const params = (UploadMock as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][0] as { params: { Bucket: string; Key: string } };
    expect(params.params.Bucket).toBe("test-bucket");
    // db/YYYY-MM-DD-HH-mm-ss.dump.age
    expect(params.params.Key).toMatch(
      /^db\/\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.dump\.age$/,
    );
    expect(result.key).toBe(params.params.Key);
  });

  it("dumps through BACKUP_DATABASE_URL as it is, with no role", async () => {
    process.env.BACKUP_DATABASE_URL = "postgres://bk:s3cret@h:5432/d";
    process.env.SYSTEM_DATABASE_URL = "postgres://sys:other@h:5432/d";
    await processBackup({ data: {} } as never);
    const [, args, { env }] = dumpCall();
    expect(args.join(" ")).toContain("bk@h:5432/d");
    expect(args.join(" ")).not.toContain("--role");
    expect(args.join(" ")).not.toContain("s3cret");
    expect(env.PGPASSWORD).toBe("s3cret");
  });

  it("dumps through the system login as opentab_backup when there is no backup login", async () => {
    process.env.DATABASE_URL = "postgres://app:s3cret@h:5432/d";
    process.env.SYSTEM_DATABASE_URL = "postgres://sys:other@h:5432/d";
    await processBackup({ data: {} } as never);
    const [, args, { env }] = dumpCall();
    expect(args).toContain("--role=opentab_backup");
    expect(args.join(" ")).toContain("sys@h:5432/d");
    expect(args.join(" ")).not.toContain("other");
    expect(env.PGPASSWORD).toBe("other");
  });

  it("falls back to DATABASE_URL, also for empty settings", async () => {
    process.env.DATABASE_URL = "postgres://app:s3cret@h:5432/d";
    process.env.SYSTEM_DATABASE_URL = "";
    process.env.BACKUP_DATABASE_URL = "";
    await processBackup({ data: {} } as never);
    const [, args] = dumpCall();
    expect(args).toContain("--role=opentab_backup");
    expect(args.join(" ")).toContain("app@h:5432/d");
  });

  it("names BACKUP_DATABASE_URL when no login is set", async () => {
    delete process.env.DATABASE_URL;
    await expect(processBackup({ data: {} } as never)).rejects.toThrow(
      /BACKUP_DATABASE_URL/,
    );
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("never asks pg_dump to skip row-level security, in either mode", async () => {
    await processBackup({ data: {} } as never);
    expect(dumpCall()[1]).not.toContain("--enable-row-security");
    spawnMock.mockClear();
    (spawnMock as unknown as { __reset: () => void }).__reset();
    const [, args] = await combinedDump();
    expect(args).not.toContain("--enable-row-security");
  });

  it("combined mode dumps as opentab_backup in the snapshot, password in the environment only", async () => {
    process.env.SYSTEM_DATABASE_URL = "postgres://sys:other@h:5432/d";
    const [, args, { env }] = await combinedDump();
    expect(args).toContain("--role=opentab_backup");
    expect(args).toContain("--snapshot");
    expect(args.join(" ")).not.toContain("other");
    expect(env.PGPASSWORD).toBe("other");
  });

  it("combined mode with its own backup login uses it with no role", async () => {
    process.env.BACKUP_DATABASE_URL = "postgres://bk:pw@h:5432/d";
    delete process.env.DATABASE_URL;
    const [, args] = await combinedDump();
    expect(args.join(" ")).not.toContain("--role");
    expect(args.join(" ")).toContain("bk@h:5432/d");
  });

  it("kills a dump that is still alive when the time limit passes, so the job fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      handlers.dumpHangs = true;
      uploadDoneMock.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            const dump = spawnMock.mock.results[1].value as EventEmitter;
            dump.once("close", (code) =>
              code === 0 ? resolve({}) : reject(new Error("dump ended")),
            );
          }),
      );
      const done = processBackup({ data: {} } as never);
      let dump = { kill: undefined as unknown };
      await Promise.all([
        expect(done).rejects.toThrow(/stopped after 4 hours/),
        (async () => {
          await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 1);
          dump = spawnMock.mock.results[1].value as { kill: unknown };
          expect(dump.kill).not.toHaveBeenCalledWith("SIGKILL");
          await vi.advanceTimersByTimeAsync(1);
        })(),
      ]);
      expect(dump.kill).toHaveBeenCalledWith("SIGKILL");
      expect(
        (spawnMock.mock.results[2].value as { kill: unknown }).kill,
      ).toHaveBeenCalledWith("SIGKILL");
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs what pg_dump printed, in both modes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const mode of ["database", "combined"]) {
        warn.mockClear();
        spawnMock.mockClear();
        (spawnMock as unknown as { __reset: () => void }).__reset();
        if (mode === "combined") await combinedDump();
        else await processBackup({ data: {} } as never);
        const dump = spawnMock.mock.results[1].value as EventEmitter & {
          stderr: EventEmitter;
        };
        dump.stderr.emit(
          "data",
          Buffer.from("permission denied for table contact"),
        );
        expect(warn.mock.calls.join("\n"), mode).toContain(
          "permission denied for table contact",
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("leaves no timer behind after a good run", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await processBackup({ data: {} } as never);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws when BACKUP_AGE_PUBLIC_KEY is missing", async () => {
    delete process.env.BACKUP_AGE_PUBLIC_KEY;
    await expect(processBackup({ data: {} } as never)).rejects.toThrow(
      /AGE_PUBLIC_KEY/,
    );
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("throws when BACKUP_AGE_PUBLIC_KEY is invalid (age validator exits non-zero)", async () => {
    handlers.validatorCloseCode = 1;
    handlers.validatorStderr =
      "invalid recipient: a synthetic private identity";
    await expect(processBackup({ data: {} } as never)).rejects.toThrow(
      /^invalid age recipient \(exit 1\)$/,
    );
    expect(spawnMock).toHaveBeenCalledOnce();
  });
});
