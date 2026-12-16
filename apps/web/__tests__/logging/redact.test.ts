import { describe, it, expect } from "vitest";
import { redactRemote } from "@/lib/logging";
import { redactLocal, REMOTE_KEYS } from "@/lib/logging/redact";

describe("redactRemote", () => {
  it("keeps fixed fields", () => {
    const fields = {
      module: "invoices",
      event: "invoices.sent",
      traceId: "a".repeat(32),
      orgId: "org-12345678",
      errorCode: "mail.failed",
    };
    expect(redactRemote("m", fields).attributes).toEqual(fields);
  });

  it("drops an unknown key and lists its name only", () => {
    const result = redactRemote("m", { userEmail: "x@y.com", count: 2 });
    expect(result.attributes).toEqual({ count: 2, droppedKeys: "userEmail" });
    expect(JSON.stringify(result)).not.toContain("x@y.com");
  });

  it("drops objects, arrays, null and Errors on allowed keys", () => {
    const result = redactRemote("m", {
      error: new Error("boom"),
      reason: ["a"],
      kind: { a: 1 },
      model: null,
    });
    expect(result.attributes).toEqual({
      droppedKeys: "error,reason,kind,model",
    });
  });

  it("skips undefined values without listing them", () => {
    const result = redactRemote("m", { traceId: undefined, count: 1 });
    expect(result.attributes).toEqual({ count: 1 });
  });

  it("drops all-digit id values and keeps uuids", () => {
    expect(redactRemote("m", { orgId: "123456789" }).attributes).toEqual({
      droppedKeys: "orgId",
    });
    const id = "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab";
    expect(redactRemote("m", { orgId: id }).attributes).toEqual({ orgId: id });
  });

  it("drops token keys with spaced or email-like values", () => {
    for (const value of ["a b", "x@y.com"]) {
      expect(redactRemote("m", { kind: value }).attributes).toEqual({
        droppedKeys: "kind",
      });
    }
  });

  it("scrubs text keys and the message", () => {
    const result = redactRemote("fail for bob@example.com", {
      error: "EAUTH for bob@example.com",
    });
    expect(result.message).toBe("fail for [email]");
    expect(result.attributes.error).toBe("EAUTH for [email]");
  });

  it("does not copy __proto__ or constructor", () => {
    const data = JSON.parse('{"__proto__":{"x":1},"constructor":"c"}');
    const keys = Object.keys(redactRemote("m", data).attributes);
    expect(keys).not.toContain("__proto__");
    expect(keys).not.toContain("constructor");
  });

  it("lists at most 10 dropped names", () => {
    const data: Record<string, unknown> = {};
    for (let i = 1; i <= 15; i++) data[`k${i}`] = "v";
    const names = String(redactRemote("m", data).attributes.droppedKeys);
    expect(names.split(",")).toHaveLength(10);
  });

  it("does not list key names that carry data", () => {
    const result = redactRemote("m", { "a@b.com": "v", k123456789: "v" });
    expect(result.attributes.droppedKeys).toBeUndefined();
  });

  it("has exact key names, and every *Id key is an id", () => {
    for (const [key, kind] of Object.entries(REMOTE_KEYS)) {
      expect(key).not.toMatch(/[*?]/);
      if (key.endsWith("Id")) expect(kind).toBe("id");
    }
  });
});

describe("redactLocal", () => {
  it("redacts deny-listed keys at any depth, including nested arrays", () => {
    const data = { items: [{ password: "p" }, [{ apiKey: "k" }]], note: "ok" };
    expect(redactLocal(data)).toEqual({
      items: [{ password: "[REDACTED]" }, [{ apiKey: "[REDACTED]" }]],
      note: "ok",
    });
  });

  it("redacts case-insensitively", () => {
    expect(redactLocal({ Token: "t" })).toEqual({ Token: "[REDACTED]" });
  });
});

describe("event field", () => {
  it("keeps a long hyphenated event name", () => {
    const attributes = redactRemote("m", {
      event: "billing.read-file-for-email-at-file",
    }).attributes;
    expect(attributes.event).toBe("billing.read-file-for-email-at-file");
    expect(attributes.droppedKeys).toBeUndefined();
  });

  it("keeps a short dotted event name", () => {
    const attributes = redactRemote("m", { event: "billing.sent" }).attributes;
    expect(attributes.event).toBe("billing.sent");
  });

  it.each([
    "Has Spaces",
    "billing.123456789012",
    "a".repeat(30),
    `${"a".repeat(81)}.x`,
    "billing/../x",
  ])("drops the malformed event name %j", (event) => {
    const attributes = redactRemote("m", { event }).attributes;
    expect(attributes.event).toBeUndefined();
    expect(String(attributes.droppedKeys).split(",")).toContain("event");
  });
});
