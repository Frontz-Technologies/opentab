import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";

// A real S3 client talks to a real server that takes the request and never answers.
// Only the child processes are fake, so a dump can stay alive while S3 is silent.
type Fake = EventEmitter & {
  stdout: PassThrough;
  stderr: EventEmitter;
  stdin: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

const { procs, spawnMock } = vi.hoisted(() => {
  const procs: Record<string, unknown>[] = [];
  const spawnMock = vi.fn();
  return { procs, spawnMock };
});
vi.mock("node:child_process", () => ({ spawn: spawnMock, execFile: vi.fn() }));

import { processBackup } from "../../lib/jobs/processors/backup";

const realSetTimeout = globalThis.setTimeout;
const LIMIT = 4 * 60 * 60 * 1000;

function fakeProc(): Fake {
  const p = new EventEmitter() as Fake;
  p.stdout = new PassThrough();
  p.stderr = new EventEmitter();
  p.stdin = new PassThrough();
  p.kill = vi.fn(() => {
    p.stdout.end();
    p.emit("close", null);
    return true;
  });
  return p;
}

let server: Server;
let requests: number;

async function until(check: () => boolean) {
  for (let i = 0; i < 2000 && !check(); i++) {
    await new Promise((r) => realSetTimeout(r, 5));
  }
  expect(check()).toBe(true);
}

beforeEach(async () => {
  requests = 0;
  procs.length = 0;
  server = createServer((req) => {
    requests++;
    req.resume(); // takes the data, never answers
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  Object.assign(process.env, {
    DATABASE_URL: "postgres://u:p@h:5432/d",
    BACKUP_S3_BUCKET: "b",
    BACKUP_S3_REGION: "r",
    BACKUP_S3_ENDPOINT: `http://127.0.0.1:${port}`,
    BACKUP_S3_ACCESS_KEY: "k",
    BACKUP_S3_SECRET_KEY: "s",
    BACKUP_AGE_PUBLIC_KEY: "age1xyz",
  });
  delete process.env.BACKUP_MODE;
  delete process.env.BACKUP_DATABASE_URL;
  delete process.env.SYSTEM_DATABASE_URL;
  let n = 0;
  spawnMock.mockReset();
  spawnMock.mockImplementation(() => {
    const p = fakeProc();
    procs.push(p as unknown as Record<string, unknown>);
    if (n++ === 0) setImmediate(() => p.emit("close", 0)); // the age validator
    return p;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const settle = (done: Promise<unknown>) =>
  done.then(
    () => "resolved",
    (e: Error) => `rejected: ${e.message}`,
  );
// Real time: the fake clock has already moved on.
const within3s = (result: Promise<string>) =>
  Promise.race([
    result,
    new Promise<string>((r) => realSetTimeout(() => r("still pending"), 3000)),
  ]);

describe("backup against an S3 server that never answers", () => {
  it("a small PUT: the job fails at the time limit", async () => {
    const result = settle(processBackup({ data: {} } as never));
    await until(() => procs.length === 3);
    const [, dump, age] = procs as unknown as Fake[];
    age.stdout.end(Buffer.from("small"));
    dump.emit("close", 0);
    age.emit("close", 0);
    await until(() => requests === 1);
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(await within3s(result)).toBe(
      "rejected: The backup was stopped after 4 hours",
    );
  });

  it("a multipart upload with the dump alive: the job fails at the time limit", async () => {
    const result = settle(processBackup({ data: {} } as never));
    await until(() => procs.length === 3);
    const [, dump, age] = procs as unknown as Fake[];
    age.stdout.write(Buffer.alloc(17 * 1024 * 1024));
    await until(() => requests === 1);
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(await within3s(result)).toBe(
      "rejected: The backup was stopped after 4 hours",
    );
    expect(dump.kill).toHaveBeenCalledWith("SIGKILL");
  });
});
