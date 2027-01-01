import { beforeEach, describe, expect, it, vi } from "vitest";

const { logError, loadMock } = vi.hoisted(() => ({
  logError: vi.fn(),
  loadMock: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    error: logError,
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) => fn({}),
}));

vi.mock("@/lib/ai-threads/store", () => ({
  loadThreadVersioned: loadMock,
  saveThread: vi.fn(),
}));

import { describeError } from "@/lib/ai-threads/describe-error";
import { saveOnEnd } from "@/lib/ai-threads/save-on-end";

const SECRET = "Failed query: update ... params: Total revenue of Acme Ltd";

describe("describeError", () => {
  it("gives the code or the name, never the message", () => {
    const withCode = Object.assign(new Error(SECRET), { code: "40001" });
    expect(describeError(withCode)).toBe("40001");
    expect(describeError(new TypeError(SECRET))).toBe("TypeError");
    expect(describeError(SECRET)).toBe("unknown");
    // Drizzle keeps the driver's code on `cause`.
    const wrapped = new Error(SECRET, { cause: { code: "23505" } });
    expect(describeError(wrapped)).toBe("23505");
  });
});

describe("saveOnEnd logging", () => {
  beforeEach(() => vi.clearAllMocks());

  it("logs a failed save without the conversation", async () => {
    loadMock.mockRejectedValue(
      Object.assign(new Error(SECRET), { code: "57014" }),
    );

    await saveOnEnd(
      "org-1",
      "user-1",
      "thread-1",
      "u1",
    )({
      responseMessage: {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "hello" }],
      },
    });

    expect(logError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logError.mock.calls)).not.toContain("Acme");
    expect(logError.mock.calls[0][1]).toMatchObject({ error: "57014" });
  });
});
