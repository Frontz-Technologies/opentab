import { afterEach, expect, it, vi } from "vitest";
import { failedQuery, VALUE } from "./helpers/query-error-fixtures";

vi.mock("@/lib/demo", () => ({
  closeDemoAccount: () => Promise.reject(failedQuery()),
  checkDemoAddress: () => Promise.reject(failedQuery()),
}));
vi.mock("@/lib/auth-server", () => ({ auth: { $context: {} } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(["true", "false"])(
  "reports a failed demo check without its values (demo mode %s)",
  async (demo) => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", demo);
    vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { register } = await import("@/instrumentation");

    await register();

    const seen = error.mock.calls.flat() as Error[];
    const reported = seen.find((a) => a instanceof Error)!;
    expect(reported.name).toBe("QueryError");
    expect([reported.stack, JSON.stringify(reported)].join()).not.toContain(
      VALUE,
    );
  },
);
