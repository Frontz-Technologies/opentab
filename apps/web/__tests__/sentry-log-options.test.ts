import { describe, it, expect } from "vitest";
import type { Log } from "@sentry/nextjs";
import { sentryLogOptions } from "@/lib/sentry/log-options";

function run(log: object) {
  return sentryLogOptions.beforeSendLog(log as unknown as Log);
}

describe("sentryLogOptions.beforeSendLog", () => {
  it("keeps allow-listed attributes and SDK attributes", () => {
    const attributes = {
      module: "billing",
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
      "sentry.release": "1.2.3",
      "sentry.sdk.name": "sentry.javascript.nextjs",
    };
    expect(
      run({ level: "info", message: "hi", attributes })?.attributes,
    ).toEqual(attributes);
  });

  it("drops attributes that are not allow-listed, user ones included", () => {
    const result = run({
      level: "info",
      message: "hi",
      attributes: {
        "user.email": "jane@example.com",
        userEmail: "jane@example.com",
        count: 2,
      },
    });
    expect(result?.attributes).toEqual({ count: 2, droppedKeys: "userEmail" });
    expect(JSON.stringify(result)).not.toContain("jane@example.com");
  });

  it("keeps only the exact SDK attributes, not other sentry.* keys", () => {
    const result = run({
      level: "info",
      message: "hi",
      attributes: {
        "sentry.release": "1.2.3",
        "sentry.environment": "production",
        "sentry.sdk.name": "sentry.javascript.nextjs",
        "sentry.sdk.version": "11.20.0",
        "sentry.trace.parent_span_id": "a1b2c3d4e5f60718",
        "sentry.message.parameter.0": "jane@example.com",
        "sentry.message.template": "mail to jane@example.com",
        "sentry.custom": "jane@example.com",
      },
    });
    expect(Object.keys(result?.attributes ?? {}).sort()).toEqual([
      "sentry.environment",
      "sentry.release",
      "sentry.sdk.name",
      "sentry.sdk.version",
      "sentry.trace.parent_span_id",
    ]);
    expect(JSON.stringify(result)).not.toContain("jane@example.com");
  });

  it("drops an SDK attribute whose value carries data", () => {
    const result = run({
      level: "info",
      message: "hi",
      attributes: { "sentry.release": "jane@example.com" },
    });
    expect(result?.attributes).toEqual({});
  });

  it("scrubs the message", () => {
    const result = run({
      level: "info",
      message: "mail to jane@example.com failed",
      attributes: {},
    });
    expect(result?.message).toBe("mail to [email] failed");
  });

  it("does not copy extra fields", () => {
    const result = run({
      level: "info",
      message: "hi",
      attributes: {},
      body: "secret",
    });
    expect(Object.keys(result ?? {}).sort()).toEqual([
      "attributes",
      "level",
      "message",
      "severityNumber",
    ]);
  });

  it("drops the log when it throws", () => {
    const attributes = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("x");
        },
      },
    );
    expect(run({ level: "info", message: "hi", attributes })).toBeNull();
  });

  it("drops the user and replay attributes the SDK adds", () => {
    const result = run({
      level: "info",
      message: "hello",
      attributes: {
        "user.id": "u-12345678",
        "user.email": "jane@example.com",
        "user.name": "Jane Doe",
        "sentry.replay_id": "0123456789abcdef0123456789abcdef",
        "sentry.release": "1.2.3",
      },
    });

    const keys = Object.keys(result?.attributes ?? {});
    expect(keys).toContain("sentry.release");
    expect(keys.filter((k) => k.startsWith("user."))).toEqual([]);
    expect(keys).not.toContain("sentry.replay_id");

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("jane@example.com");
    expect(serialized).not.toContain("Jane Doe");
    expect(serialized).not.toContain("u-12345678");
    expect(serialized).not.toContain("0123456789abcdef0123456789abcdef");
  });
});

describe("sentryDataCollection", () => {
  it("sets every key off, except source context lines at the SDK default", () => {
    expect(sentryLogOptions.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 5,
    });
  });
});
