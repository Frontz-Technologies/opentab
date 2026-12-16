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
      orgId: "org-12345678",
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

  it("drops template parameters but keeps the template", () => {
    const result = run({
      level: "info",
      message: "hi",
      attributes: {
        "sentry.message.parameter.0": "jane@example.com",
        "sentry.message.template": "mail to %s",
      },
    });
    expect(result?.attributes).toEqual({
      "sentry.message.template": "mail to %s",
    });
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
