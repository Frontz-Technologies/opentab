import { describe, it, expect } from "vitest";
import {
  isOrgStorageKey,
  isOrgTempKey,
  safeExtension,
} from "@/lib/storage/keys";

const ORG = "org1";

describe("isOrgStorageKey", () => {
  const valid = [
    "org1/expenses/3f2a.pdf",
    "org1/expenses/tmp/tmp_3f2a-11.jpg",
    "org1/imports/tmp/tmp_3f2a.csv",
    "org1/sources/abc123.bin",
    "org1/expenses/UPPER.PDF",
    "org1/a",
    "org1/..hidden-ish/x",
    "org1/a..b/x",
  ];
  it.each(valid)("accepts %s", (key) => {
    expect(isOrgStorageKey(ORG, key)).toBe(true);
  });

  const invalid: [string, unknown][] = [
    ["empty string", ""],
    ["not a string", 42],
    ["undefined", undefined],
    ["org only", "org1"],
    ["org with trailing slash only", "org1/"],
    ["org prefix without a slash", "org1suffix/x"],
    ["other org", "org2/expenses/a.pdf"],
    ["leading slash", "/org1/expenses/a.pdf"],
    ["dot-dot part", "org1/../x"],
    ["dot-dot part later", "org1/expenses/../../x"],
    ["single dot part", "org1/./x"],
    ["dots-only part", "org1/expenses/.../x"],
    ["empty part", "org1//x"],
    ["trailing slash", "org1/expenses/"],
    ["backslash", "org1/expenses\\a.pdf"],
    ["percent sign", "org1/expenses/%2e%2e"],
    ["control character", "org1/expenses/a\u0001.pdf"],
    ["NUL character", "org1/expenses/a\u0000.pdf"],
    ["newline", "org1/expenses/a\n.pdf"],
    ["space", "org1/expenses/a b.pdf"],
    ["non-ASCII letter", "org1/expenses/é.pdf"],
    ["colon", "org1/expenses/C:x"],
    ["over 512 characters", `org1/${"a".repeat(508)}`],
  ];
  it.each(invalid)("rejects %s", (_name, key) => {
    expect(isOrgStorageKey(ORG, key)).toBe(false);
  });

  it("accepts a key of exactly 512 characters", () => {
    const key = `org1/${"a".repeat(507)}`;
    expect(key).toHaveLength(512);
    expect(isOrgStorageKey(ORG, key)).toBe(true);
  });

  it.each(["", ".", "..", "a/b", "a b", "a\\b"])(
    "rejects the unsafe org id %j",
    (orgId) => {
      expect(isOrgStorageKey(orgId, `${orgId}/x`)).toBe(false);
    },
  );
});

describe("isOrgTempKey", () => {
  it.each([
    "org1/expenses/tmp/tmp_abc.pdf",
    "org1/imports/tmp/tmp_abc.csv",
    "org1/expenses/tmp/tmp_abc.PDF",
  ])("accepts %s", (key) => {
    expect(isOrgTempKey(ORG, key)).toBe(true);
  });

  it.each([
    "org1/expenses/abc.pdf",
    "org1/sources/abc.pdf",
    "org1/expenses/tmp/",
    "org1/expenses/tmp",
    "org1/expenses/tmp/sub/abc.pdf",
    "org1/expenses/tmp/../abc.pdf",
    "org1/expenses/tmp/../../x",
    "org1/other/tmp/abc.pdf",
    "org2/expenses/tmp/abc.pdf",
    "org1suffix/expenses/tmp/abc.pdf",
    "x/tmp/../../file",
    "org1/expenses/tmp/a b.pdf",
    "org1/expenses/tmp/a%2eb.pdf",
  ])("rejects %s", (key) => {
    expect(isOrgTempKey(ORG, key)).toBe(false);
  });
});

describe("safeExtension", () => {
  it.each([
    ["receipt.pdf", "pdf"],
    ["Receipt.PDF", "pdf"],
    ["a.b.jpeg", "jpeg"],
    ["noextension", "bin"],
    ["trailingdot.", "bin"],
    ["x.p/df", "bin"],
    ["x.a b", "bin"],
    ["x.verylongextension", "bin"],
    ["x.é", "bin"],
    ["", "bin"],
  ])("%j -> %s", (name, ext) => {
    expect(safeExtension(name)).toBe(ext);
  });
});
