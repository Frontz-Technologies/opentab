import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { contacts, organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { QueryError, toQueryError } from "@opentab/db/query-error";
import { errorDetail } from "@/lib/capabilities/core/failure";
import { defineOrgJob } from "@/lib/jobs/define-job";
import { createLogger, type Logger } from "@/lib/logging/logger";
import { beforeSend } from "@/lib/sentry/before-send";
import { inNoOrg, inOrg, inUser, resolveSharePackage } from "@/lib/tenancy";
import { system } from "@/lib/tenancy/system";
import {
  createContactDef,
  ctxFor,
  executorFor,
  ORG as ACTING_ORG,
  USER as ACTING_USER,
} from "./helpers/capability-fixtures";
import { failedQuery } from "./helpers/query-error-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

const { remote } = vi.hoisted(() => ({ remote: vi.fn() }));

vi.mock("@/lib/logging/sentry-ready", () => ({
  sentryReady: async () => ({
    withScope: (run: (scope: unknown) => void) =>
      run({ setTag: () => {}, setExtras: remote, setFingerprint: () => {} }),
    captureException: () => {},
    logger: {},
  }),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return db;
  },
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => db,
}));

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(() => teardown());

const VALUE = "sample value";
const ORG = "11111111-1111-4111-8111-111111111111";
const badCast = (on: Db) => on.execute(sql`select ${VALUE}::numeric`);
const noName = (on: Db) =>
  on.insert(contacts).values({ orgId: ORG, email: VALUE } as never);

const thrownBy = (run: () => Promise<unknown>) =>
  run().then(
    () => {
      throw new Error("no error");
    },
    (e: unknown) => e as QueryError & { cause: Error & { code?: string } },
  );

/** Everything an error can show: message, stack, fields and cause. */
const shown = (e: Error) =>
  [
    e.message,
    e.stack,
    JSON.stringify(e),
    (e.cause as Error | undefined)?.message,
    JSON.stringify(e.cause),
  ].join("\n");

function lines(run: () => void): string {
  const out: string[] = [];
  const spy = vi
    .spyOn(console, "error")
    .mockImplementation((l: string) => void out.push(l));
  run();
  spy.mockRestore();
  return out.join("\n");
}

describe("a failed query that leaves a scope", () => {
  const entries = {
    inOrg: () => inOrg({ orgId: ORG }, badCast),
    inUser: () => inUser(ORG, badCast),
    inNoOrg: () => inNoOrg(badCast),
    "a savepoint inside a scope": () =>
      inNoOrg((tx) => tx.transaction((inner) => badCast(inner))),
  };

  it.each(Object.entries(entries))("is clean from %s", async (_, run) => {
    const err = await thrownBy(run);
    expect(err).toBeInstanceOf(QueryError);
    expect(err).toMatchObject({ code: "22P02", cause: { code: "22P02" } });
    expect(shown(err)).not.toContain(VALUE);
    expect(shown(err)).not.toMatch(/\$1|params:/);
    expect(toQueryError(err)).toBe(err);
  });

  it("names the operation, SQLSTATE and constraint", async () => {
    const err = await thrownBy(() => inOrg({ orgId: ORG }, noName));
    expect(err.message).toBe(
      "Failed query (insert contact 23502 display_name)",
    );
    expect(err.column).toBe("display_name");
    expect(err.cause.message).toContain("not-null constraint");
    expect(shown(err)).not.toContain(VALUE);
  });

  it("is clean from the system and share lookups", async () => {
    const lookup = await thrownBy(() =>
      system.markOutboxRowFailed({ id: VALUE, orgId: ORG }, "x", false),
    );
    const share = await thrownBy(() => resolveSharePackage("\u0000" + VALUE));
    for (const err of [lookup, share]) {
      expect(err.name).toBe("QueryError");
      expect(shown(err)).not.toContain(VALUE);
    }
  });

  it("leaves an app error as it is", async () => {
    const own = new Error("mine");
    await expect(
      inNoOrg(async () => {
        throw own;
      }),
    ).rejects.toBe(own);
  });

  // BullMQ stores the message and stack of what a job throws.
  it("is what a job failure stores", async () => {
    const job = defineOrgJob(
      "q",
      (await import("zod")).z.object({ orgId: (await import("zod")).z.uuid() }),
      (_, ctx) => ctx.inOrg(badCast),
    );
    const err = await thrownBy(() => job({ data: { orgId: ORG } } as never));
    expect(shown(err)).not.toContain(VALUE);
  });
});

describe("a failed query caught inside a scope", () => {
  /** Logs the error of a scope and gives the lines back to assert outside it. */
  async function logged(
    write: (log: Logger, err: Error) => void,
  ): Promise<string> {
    const err = await thrownBy(() => badCast(db));
    return lines(() => write(createLogger("test"), err));
  }

  it.each<[string, (log: Logger, err: Error) => void]>([
    ["an error", (log, err) => log.error("x", { error: err })],
    ["a message", (log, err) => log.error("x", { nested: [err.message] })],
    ["the log text", (log, err) => log.error(err.message)],
  ])("is cut by the logger as %s", async (_, write) => {
    const out = await logged(write);
    expect(out).toContain("Failed query");
    expect(out).not.toContain(VALUE);
    expect(out).not.toMatch(/\$1|params:/);
  });

  it("keeps the SQLSTATE where the error itself is logged", async () => {
    const out = await logged((log, err) =>
      log.error("x", { errorMessage: err }),
    );
    expect(out).toContain('"errorMessage":"Failed query (22P02)"');
  });

  it("is named by its code when it has no message", () => {
    const down = Object.assign(new AggregateError([]), {
      code: "ECONNREFUSED",
    });
    const out = lines(() => createLogger("test").error("x", { error: down }));
    expect(out).toContain('"error":"ECONNREFUSED"');
  });

  it("is cut before it reaches the remote sinks", async () => {
    const err = await thrownBy(() => badCast(db));
    lines(() => createLogger("test").error("x", { errorMessage: err.message }));
    await vi.waitFor(() => expect(remote).toHaveBeenCalled());
    expect(remote.mock.calls[0]![0]).toMatchObject({
      errorMessage: "Failed query",
    });
  });

  it("is cut by the Sentry filter, cause included", async () => {
    const raw = await thrownBy(() => badCast(db));
    const wrapper = new Error("wrapped", { cause: raw });
    const event = beforeSend(
      {
        type: undefined,
        exception: {
          values: [
            { value: raw.cause.message },
            { value: raw.message },
            { value: "wrapped" },
          ],
        },
      },
      { originalException: wrapper },
    );
    expect(JSON.stringify(event)).not.toContain(VALUE);
  });

  it("is cleaned inside an AggregateError", async () => {
    const raw = await thrownBy(() => badCast(db));
    const event = beforeSend(
      {
        type: undefined,
        exception: { values: [{ value: raw.cause.message }] },
      },
      { originalException: new AggregateError([raw], "both") },
    );
    expect(JSON.stringify(event)).not.toContain(VALUE);
  });

  it("is named for a failed after-commit hook", async () => {
    await db
      .insert(organisations)
      .values(testOrg({ id: ACTING_ORG, name: "Org", slug: "org" }));
    await db
      .insert(users)
      .values({ id: ACTING_USER, email: "user@example.test", name: "User" });
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(() => Promise.reject(failedQuery()));
          return { id: "h" };
        },
      }),
    );
    vi.stubEnv("NODE_ENV", "production");
    const out: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l) => void out.push(l));
    await execute("create_contact", { name: "A" }, ctxFor(db));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    expect(out.join("")).toContain("Failed query (select contact 22P02)");
    expect(out.join("")).not.toContain(VALUE);
  });

  it("is named in the production log", async () => {
    const raw = await thrownBy(() => badCast(db));
    vi.stubEnv("NODE_ENV", "production");
    expect(errorDetail(raw)).toEqual({
      errorName: "QueryError",
      errorMessage: "Failed query (22P02)",
    });
    expect(errorDetail(new Error(VALUE))).toEqual({ errorName: "Error" });
    vi.unstubAllEnvs();
  });
});
