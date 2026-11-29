import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  alive,
  buildSessionIds,
  isRunning,
  parseArgs,
  readEnvLocal,
  redact,
  withDatabase,
} from "../../../scripts/qa-lib.mjs";

// The pure parts of scripts/qa.mjs. Nothing here starts a process or
// touches a database.

describe("parseArgs", () => {
  it("parses every option and boolean", () => {
    const { opts, rest } = parseArgs([
      "--prod",
      "--port",
      "8080",
      "--url",
      "http://x",
      "--name",
      "n",
      "--id",
      "i",
      "--all",
      "--errors",
      "--lines",
      "5",
      "--keep-db",
      "--no-worker",
    ]);
    expect(opts).toEqual({
      flags: {},
      prod: true,
      port: 8080,
      url: "http://x",
      name: "n",
      id: "i",
      all: true,
      errors: true,
      lines: 5,
      keepDb: true,
      noWorker: true,
    });
    expect(rest).toEqual([]);
  });

  it("collects repeated --flag values and keeps '=' inside a value", () => {
    const { opts } = parseArgs([
      "--flag",
      "A=1",
      "--flag",
      "B=x=y",
      "--flag",
      "C=",
    ]);
    expect(opts.flags).toEqual({ A: "1", B: "x=y", C: "" });
  });

  it("rejects a --flag that is not KEY=VALUE", () => {
    for (const argv of [["--flag", "NOPE"], ["--flag", "=x"], ["--flag"]]) {
      expect(() => parseArgs(argv)).toThrow("--flag expects KEY=VALUE");
    }
  });

  it("passes unknown args through in order", () => {
    const { rest } = parseArgs(["e2e/01.spec.ts", "--prod", "--grep", "x"]);
    expect(rest).toEqual(["e2e/01.spec.ts", "--grep", "x"]);
  });
});

describe("readEnvLocal", () => {
  it("skips comments and blanks, strips quotes and handles CRLF", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-lib-"));
    try {
      const file = path.join(dir, ".env.local");
      fs.writeFileSync(
        file,
        "# comment\r\n\r\nA=b=c\r\nB=\"hello world\"\r\nC='single'\r\n  D = plain \r\nnot a pair\r\n",
      );
      expect(readEnvLocal(file)).toEqual({
        A: "b=c",
        B: "hello world",
        C: "single",
        D: "plain",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns an empty object when the file is missing", () => {
    expect(readEnvLocal(path.join(os.tmpdir(), "no-such-dir", ".env"))).toEqual(
      {},
    );
  });
});

describe("withDatabase", () => {
  it("swaps the database and keeps credentials and the query string", () => {
    expect(
      withDatabase("postgres://u:p@host:5432/old?sslmode=require&x=1", "new"),
    ).toBe("postgres://u:p@host:5432/new?sslmode=require&x=1");
  });
});

describe("redact", () => {
  it("hides the password and keeps user and host", () => {
    const out = redact("postgres://user:secret@host:5432/db");
    expect(out).not.toContain("secret");
    expect(out).toBe("postgres://user:***@host:5432/db");
  });

  it("leaves a URL without a password as it is", () => {
    expect(redact("postgres://host:5432/db")).toBe("postgres://host:5432/db");
  });
});

describe("buildSessionIds", () => {
  const now = new Date(2026, 0, 2, 3, 4, 5);

  it("sanitises the name and appends a local timestamp", () => {
    const { id, db } = buildSessionIds("My Feature!", now);
    expect(id).toBe("My-Feature--20260102-030405");
    expect(db).toBe("opentab_qa_my_feature__20260102_030405");
  });

  it("makes lowercase database names that start with opentab_qa_", () => {
    const { db } = buildSessionIds("MiXeD-Case", now);
    expect(db.startsWith("opentab_qa_")).toBe(true);
    expect(db).toBe(db.toLowerCase());
    expect(db).toMatch(/^[a-z0-9_]+$/);
  });

  it("defaults the name to qa", () => {
    expect(buildSessionIds(undefined, now).id).toBe("qa-20260102-030405");
  });
});

describe("alive and isRunning", () => {
  it("treats the current process as alive and missing pids as dead", () => {
    expect(alive(process.pid)).toBe(true);
    expect(alive(undefined)).toBe(false);
    expect(alive(0)).toBe(false);
    expect(alive(2147483646)).toBe(false);
  });

  it("does not call a stopped session running, even with a live pid", () => {
    expect(
      isRunning({ stoppedAt: "2026-01-01", pids: { app: process.pid } }),
    ).toBe(false);
  });

  it("calls a session running when it is not stopped and a pid is alive", () => {
    expect(isRunning({ pids: { app: 2147483646, worker: process.pid } })).toBe(
      true,
    );
  });

  it("does not call a session running when no pid is alive or none exist", () => {
    expect(isRunning({ pids: { app: 2147483646 } })).toBe(false);
    expect(isRunning({ pids: {} })).toBe(false);
    expect(isRunning({})).toBe(false);
  });
});
