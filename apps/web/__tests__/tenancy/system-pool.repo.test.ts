import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createDbMock = vi.hoisted(() => vi.fn((url: string) => ({ url })));
vi.mock("@opentab/db", () => ({ createDb: createDbMock }));

const APP_URL = "postgres://app:a@h:5432/d";
const SYSTEM_URL = "postgres://sys:s@h:5432/d";

describe("system pool url", () => {
  beforeEach(() => {
    vi.resetModules();
    createDbMock.mockClear();
    process.env.DATABASE_URL = APP_URL;
  });
  afterEach(() => {
    delete process.env.SYSTEM_DATABASE_URL;
  });

  it("uses SYSTEM_DATABASE_URL when it differs from DATABASE_URL", async () => {
    process.env.SYSTEM_DATABASE_URL = SYSTEM_URL;
    const { systemDatabaseUrl, systemDb } =
      await import("@/lib/tenancy/system-pool");
    expect(systemDatabaseUrl()).toBe(SYSTEM_URL);
    systemDb();
    expect(createDbMock).toHaveBeenCalledWith(SYSTEM_URL);
  });

  it.each([undefined, ""])("falls back to DATABASE_URL when %j", async (v) => {
    if (v === undefined) delete process.env.SYSTEM_DATABASE_URL;
    else process.env.SYSTEM_DATABASE_URL = v;
    const { systemDatabaseUrl, systemDb } =
      await import("@/lib/tenancy/system-pool");
    expect(systemDatabaseUrl()).toBe(APP_URL);
    systemDb();
    expect(createDbMock).toHaveBeenCalledWith(APP_URL);
  });
});

describe("docker-compose", () => {
  it("forwards SYSTEM_DATABASE_URL to the worker, empty by default", () => {
    const compose = readFileSync(
      join(__dirname, "../../../../docker-compose.yml"),
      "utf8",
    );
    const worker = compose.split(/^ {2}worker:$/m)[1].split(/^ {2}\S+:$/m)[0];
    expect(worker).toContain("SYSTEM_DATABASE_URL: ${SYSTEM_DATABASE_URL:-}");
  });
});
