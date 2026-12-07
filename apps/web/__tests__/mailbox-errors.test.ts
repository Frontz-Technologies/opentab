import { describe, it, expect } from "vitest";
import { UnsafeAddressError } from "@/lib/net-safety";
import { mapImapError } from "@/lib/mailbox/errors";

const withCode = (code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error("server said: secret-user-name"), { code, ...extra });

describe("mapImapError", () => {
  it.each([
    ["ETIMEDOUT", "timeout"],
    ["CONNECT_TIMEOUT", "timeout"],
    ["GREETING_TIMEOUT", "timeout"],
    ["ETIMEOUT", "timeout"],
    ["ECONNREFUSED", "connect_failed"],
    ["ENOTFOUND", "connect_failed"],
    ["EConnectionClosed", "connect_failed"],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls_failed"],
    ["CERT_HAS_EXPIRED", "tls_failed"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "tls_failed"],
    ["SOMETHING_NEW", "unknown"],
  ])("maps code %s to %s", (code, expected) => {
    expect(mapImapError(withCode(code))).toBe(expected);
  });

  it("maps a failed login to auth_failed", () => {
    expect(mapImapError(withCode("NO", { authenticationFailed: true }))).toBe(
      "auth_failed",
    );
  });

  it.each([
    "LineTooLarge",
    "LiteralTooLarge",
    "ParserError12",
    "TooManyTokens",
  ])(
    "maps a server that does not speak IMAP (%s) to connect_failed, even inside a TLS upgrade",
    (code) => {
      expect(mapImapError(withCode(code))).toBe("connect_failed");
      // imapflow marks every error raised during an upgrade as a TLS failure.
      expect(mapImapError(withCode(code, { tlsFailed: true }))).toBe(
        "connect_failed",
      );
    },
  );

  it("maps a failed TLS upgrade to tls_failed", () => {
    expect(mapImapError(withCode("X", { tlsFailed: true }))).toBe("tls_failed");
  });

  it("maps a missing folder to folder_not_found", () => {
    expect(mapImapError(withCode("NO", { mailboxMissing: true }))).toBe(
      "folder_not_found",
    );
  });

  it("maps an unsafe address to unsafe_host", () => {
    expect(mapImapError(new UnsafeAddressError("10.0.0.1 is private"))).toBe(
      "unsafe_host",
    );
  });

  it("maps a name that did not resolve to connect_failed", () => {
    expect(
      mapImapError(new UnsafeAddressError("no address", "unresolved")),
    ).toBe("connect_failed");
  });

  it.each([null, undefined, "boom", 42])("maps %p to unknown", (value) => {
    expect(mapImapError(value)).toBe("unknown");
  });

  it("returns only a code, never server text", () => {
    const result = mapImapError(
      withCode("NO", { authenticationFailed: true, responseText: "user bob" }),
    );
    expect(result).not.toContain("bob");
    expect(result).not.toContain("secret");
  });
});
