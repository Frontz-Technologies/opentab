import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertOutboundConfig,
  checkOutboundConfigOrExit,
  AllowlistError,
  describeOverrides,
  OutboundConfigError,
  resolveBaseUrl,
} from "@/lib/net-safety";

const NAME = "MYDATA_API_BASE_URL";
const DEFAULT = "https://mydatapi.aade.gr/myDATA";

describe("resolveBaseUrl", () => {
  it("returns the default when unset or blank", () => {
    expect(resolveBaseUrl(NAME, DEFAULT, {})).toBe(DEFAULT);
    expect(resolveBaseUrl(NAME, DEFAULT, { [NAME]: "  " })).toBe(DEFAULT);
  });

  it("returns the override without a trailing slash", () => {
    expect(
      resolveBaseUrl(NAME, DEFAULT, { [NAME]: "http://fake.test:8081/" }),
    ).toBe("http://fake.test:8081");
    expect(
      resolveBaseUrl(NAME, DEFAULT, { [NAME]: "http://fake.test:8081/a/b//" }),
    ).toBe("http://fake.test:8081/a/b");
  });

  it.each([
    "not a url",
    "ftp://fake.test:21",
    "http://user:pw@fake.test:8081",
    "http://fake.test:8081/?a=1",
    "http://fake.test:8081/?",
    "http://fake.test:8081/#x",
    "http://fake.test:8081#",
  ])("rejects %s", (value) => {
    expect(() => resolveBaseUrl(NAME, DEFAULT, { [NAME]: value })).toThrow(
      OutboundConfigError,
    );
  });
});

describe("describeOverrides", () => {
  it("is empty without an override", () => {
    expect(describeOverrides({})).toEqual([]);
  });

  it("shows host:port only, never the path", () => {
    expect(
      describeOverrides({ [NAME]: "http://fake.test:8081/secret/path" }),
    ).toEqual([`${NAME}=fake.test:8081`]);
    expect(describeOverrides({ [NAME]: "https://fake.test" })).toEqual([
      `${NAME}=fake.test:443`,
    ]);
  });
});

describe("assertOutboundConfig", () => {
  it("passes with nothing set", () => {
    expect(assertOutboundConfig({})).toEqual([]);
  });

  it("passes when the override is an exact list entry and reports both", () => {
    expect(
      assertOutboundConfig({
        [NAME]: "http://fake.test:8081/x",
        OUTBOUND_ALLOWED_HOSTS: "fake.test:8081",
      }),
    ).toEqual([
      `${NAME}=fake.test:8081`,
      "OUTBOUND_ALLOWED_HOSTS=fake.test:8081",
    ]);
  });

  it("throws for an override that is not listed", () => {
    expect(() =>
      assertOutboundConfig({ [NAME]: "http://fake.test:8081" }),
    ).toThrow(/not in OUTBOUND_ALLOWED_HOSTS/);
  });

  it.each(["fake.test:8082", "other.test:8081", "fake.test:443"])(
    "throws when the list has only %s",
    (list) => {
      expect(() =>
        assertOutboundConfig({
          [NAME]: "http://fake.test:8081",
          OUTBOUND_ALLOWED_HOSTS: list,
        }),
      ).toThrow(OutboundConfigError);
    },
  );

  it("throws for a malformed list even without an override", () => {
    expect(() => assertOutboundConfig({ OUTBOUND_ALLOWED_HOSTS: "*" })).toThrow(
      AllowlistError,
    );
  });

  it("throws for a malformed override", () => {
    expect(() =>
      assertOutboundConfig({
        [NAME]: "http://u:p@fake.test:8081",
        OUTBOUND_ALLOWED_HOSTS: "fake.test:8081",
      }),
    ).toThrow(OutboundConfigError);
  });

  it("keeps userinfo out of the error for a mistyped entry", () => {
    expect.assertions(2);
    try {
      assertOutboundConfig({
        OUTBOUND_ALLOWED_HOSTS: "http://user:s3cret@fake.test:8081",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(AllowlistError);
      expect((err as Error).message).not.toContain("s3cret");
    }
  });

  describe("web boot (instrumentation register)", () => {
    const KEYS = [
      "NEXT_RUNTIME",
      "ENCRYPTION_KEY",
      "SENTRY_DSN",
      NAME,
      "OUTBOUND_ALLOWED_HOSTS",
    ];
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const k of KEYS) saved[k] = process.env[k];
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.ENCRYPTION_KEY = "a".repeat(64);
      delete process.env.SENTRY_DSN;
      delete process.env.OUTBOUND_ALLOWED_HOSTS;
      delete process.env[NAME];
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      vi.restoreAllMocks();
    });

    it("exits when an override is not listed and starts when it is", async () => {
      const exit = vi
        .spyOn(process, "exit")
        .mockImplementation((() => undefined) as never);
      const { register } = await import("@/instrumentation");

      process.env[NAME] = "http://fake.test:8081";
      await register();
      expect(exit).toHaveBeenCalledWith(1);

      exit.mockClear();
      process.env.OUTBOUND_ALLOWED_HOSTS = "fake.test:8081";
      await register();
      expect(exit).not.toHaveBeenCalled();
    });

    it("flushes the remote log sink before exit on SIGTERM, only when a DSN is set", async () => {
      const flush = vi.fn().mockResolvedValue(true);
      vi.resetModules();
      vi.doMock("@/lib/logging/flush", () => ({ flushRemote: flush }));
      vi.doMock("@sentry/nextjs", () => ({ init: vi.fn() }));
      const exit = vi
        .spyOn(process, "exit")
        .mockImplementation((() => undefined) as never);
      const before = process.listeners("SIGTERM");
      const { register } = await import("@/instrumentation");
      try {
        await register();
        expect(process.listeners("SIGTERM")).toEqual(before);
        process.exit(0);
        expect(flush).not.toHaveBeenCalled();
        expect(exit).toHaveBeenCalledWith(0);

        exit.mockClear();
        process.env.SENTRY_DSN = "https://public@example.invalid/1";
        await register();
        const added = process
          .listeners("SIGTERM")
          .filter((l) => !before.includes(l));
        expect(added).toHaveLength(1);
        (added[0] as () => void)();
        process.exit(0);
        expect(exit).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
        expect(flush).toHaveBeenCalledTimes(1);
      } finally {
        exit.mockRestore();
        for (const l of process.listeners("SIGTERM")) {
          if (!before.includes(l))
            process.removeListener("SIGTERM", l as never);
        }
        vi.doUnmock("@/lib/logging/flush");
        vi.doUnmock("@sentry/nextjs");
      }
    });
  });

  it("runs before any job in the worker", () => {
    const source = fs
      .readFileSync(path.resolve(__dirname, "..", "worker.ts"), "utf-8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    const check = source.indexOf("assertOutboundConfig()");
    expect(check).toBeGreaterThan(-1);
    expect(source.indexOf("new Worker(")).toBeGreaterThan(check);
    expect(source.indexOf("registerSchedules(")).toBeGreaterThan(check);
  });

  it("exits with code 1 on a bad web boot and not on a good one", () => {
    const exit = vi.fn() as unknown as (code: number) => never;
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    checkOutboundConfigOrExit({}, exit);
    expect(exit).not.toHaveBeenCalled();
    checkOutboundConfigOrExit({ [NAME]: "http://fake.test:8081" }, exit);
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls[0][0]).toContain("fake.test:8081");
    vi.restoreAllMocks();
  });

  it("does not depend on NODE_ENV", () => {
    for (const NODE_ENV of [undefined, "production", "development", "test"]) {
      expect(() =>
        assertOutboundConfig({ NODE_ENV, [NAME]: "http://fake.test:8081" }),
      ).toThrow(OutboundConfigError);
    }
  });
});
