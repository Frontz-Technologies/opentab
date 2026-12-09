import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

  it("runs at startup in the web app and the worker", () => {
    const root = path.resolve(__dirname, "..");
    const call = {
      "instrumentation.ts": "checkOutboundConfigOrExit()",
      "worker.ts": "assertOutboundConfig()",
    };
    for (const [file, text] of Object.entries(call)) {
      expect(fs.readFileSync(path.join(root, file), "utf-8")).toContain(text);
    }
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
