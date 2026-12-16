import { describe, it, expect, vi, afterEach } from "vitest";
import { buildEndpoint, isPrivateMailboxAllowed } from "@/lib/mailbox/endpoint";

type Case = { port: number; security: "tls" | "starttls" };

describe("buildEndpoint", () => {
  describe("without the private opt-in", () => {
    it("accepts tls on 993", () => {
      expect(
        buildEndpoint({ port: 993, security: "tls" }, { allowPrivate: false }),
      ).toEqual({ ok: true, port: 993, secure: true, doSTARTTLS: false });
    });

    it("accepts starttls on 143 and requires the upgrade", () => {
      expect(
        buildEndpoint(
          { port: 143, security: "starttls" },
          { allowPrivate: false },
        ),
      ).toEqual({ ok: true, port: 143, secure: false, doSTARTTLS: true });
    });

    it.each<Case>([
      { port: 143, security: "tls" },
      { port: 993, security: "starttls" },
      { port: 1143, security: "tls" },
      { port: 25, security: "tls" },
      { port: 80, security: "starttls" },
    ])("rejects $security on port $port", (input) => {
      expect(buildEndpoint(input, { allowPrivate: false })).toEqual({
        ok: false,
        code: "invalid_port",
      });
    });
  });

  describe("with the private opt-in", () => {
    it.each<Case>([
      { port: 1143, security: "tls" },
      { port: 1143, security: "starttls" },
    ])("accepts $security on port $port", (input) => {
      const result = buildEndpoint(input, { allowPrivate: true });
      expect(result).toEqual({
        ok: true,
        port: 1143,
        secure: input.security === "tls",
        doSTARTTLS: input.security === "starttls",
      });
    });

    it.each([0, -1, 65536, 1.5, NaN])("rejects port %p", (port) => {
      expect(
        buildEndpoint({ port, security: "tls" }, { allowPrivate: true }),
      ).toEqual({ ok: false, code: "invalid_port" });
    });
  });

  it("never produces a cleartext or unverified option", () => {
    const inputs: Case[] = [
      { port: 993, security: "tls" },
      { port: 143, security: "starttls" },
      { port: 1143, security: "tls" },
      { port: 1143, security: "starttls" },
    ];
    for (const input of inputs) {
      const result = buildEndpoint(input, { allowPrivate: true });
      expect(result).not.toHaveProperty("rejectUnauthorized");
      if (result.ok && !result.secure) expect(result.doSTARTTLS).toBe(true);
    }
  });
});

describe("isPrivateMailboxAllowed", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is true only for the exact value true", () => {
    vi.stubEnv("ALLOW_PRIVATE_MAILBOX_HOSTS", "true");
    expect(isPrivateMailboxAllowed()).toBe(true);
  });

  it.each(["1", "TRUE", "false", ""])("is false for %j", (value) => {
    vi.stubEnv("ALLOW_PRIVATE_MAILBOX_HOSTS", value);
    expect(isPrivateMailboxAllowed()).toBe(false);
  });
});
