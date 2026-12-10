import { describe, expect, it } from "vitest";
import {
  AllowlistError,
  effectivePort,
  isListed,
  outboundAllowlist,
  parseAllowlist,
} from "@/lib/net-safety/allowlist";
import { isMetadataIp } from "@/lib/net-safety/assert-public-address";

describe("isMetadataIp", () => {
  it.each(["64:ff9b:1::a9fe:a9fe", "64:ff9b:1:ffff::1", "fd00:ec2::254"])(
    "treats %s as a blocked range",
    (ip) => {
      expect(isMetadataIp(ip)).toBe(true);
    },
  );

  it.each(["2001:db8::1", "64:ff9b:2::1", "8.8.8.8", "not an ip"])(
    "does not block %s by this check",
    (ip) => {
      expect(isMetadataIp(ip)).toBe(false);
    },
  );
});

describe("parseAllowlist", () => {
  it.each([undefined, "", " , "])("gives an empty list for %j", (raw) => {
    expect(parseAllowlist(raw).size).toBe(0);
  });

  it("lowercases, trims and dedupes exact host:port entries", () => {
    const list = parseAllowlist(
      " FAKE.test:8081, 127.0.0.1:9000,[::1]:8081,fake.test:8081",
    );
    expect([...list].sort()).toEqual([
      "127.0.0.1:9000",
      "[::1]:8081",
      "fake.test:8081",
    ]);
  });

  it.each([
    "fake.test",
    "fake.test:0",
    "fake.test:65536",
    "fake.test:08081",
    "*.test:80",
    "fake.test:80/path",
    "http://fake.test:80",
    "user@fake.test:80",
    "fake.test.:80",
    "127.1:80",
    "bücher.test:80",
    "[0::1]:80",
    "10.0.0.1/8:80",
    "169.254.169.254:80",
    "[fd00:ec2::254]:80",
    "[fe80::1]:80",
    "0.0.0.0:80",
    "fake.test:80:81",
  ])("rejects %j", (entry) => {
    expect(() => parseAllowlist(entry)).toThrow(AllowlistError);
  });

  it("rejects the whole list when one entry is bad", () => {
    expect(() => parseAllowlist("fake.test:80,oops")).toThrow(AllowlistError);
  });
});

describe("isListed and effectivePort", () => {
  const list = parseAllowlist("fake.test:8081,127.0.0.1:80,[::1]:8081");

  it.each([
    "http://fake.test:8081/x",
    "http://FAKE.test:8081",
    "http://127.0.0.1/x",
    "http://[::1]:8081/",
  ])("lists %s", (u) => {
    expect(isListed(list, new URL(u))).toBe(true);
  });

  it.each([
    "http://fake.test:8082",
    "http://other.test:8081",
    "https://127.0.0.1/",
    "http://fake.test.:8081",
    "http://127.0.0.2/",
  ])("does not list %s", (u) => {
    expect(isListed(list, new URL(u))).toBe(false);
  });

  it("uses 80 for http, 443 for https, and an explicit port first", () => {
    expect(effectivePort(new URL("http://a.test/"))).toBe(80);
    expect(effectivePort(new URL("https://a.test/"))).toBe(443);
    expect(effectivePort(new URL("https://a.test:8443/"))).toBe(8443);
  });
});

describe("outboundAllowlist", () => {
  it("reads the env value it is given", () => {
    expect(
      outboundAllowlist({ OUTBOUND_ALLOWED_HOSTS: "a.test:1" }).has("a.test:1"),
    ).toBe(true);
    expect(outboundAllowlist({}).size).toBe(0);
  });

  it("throws on a malformed value instead of ignoring it", () => {
    expect(() => outboundAllowlist({ OUTBOUND_ALLOWED_HOSTS: "nope" })).toThrow(
      AllowlistError,
    );
  });
});
