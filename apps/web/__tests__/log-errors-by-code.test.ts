import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(holder.db),
}));

import type { Job } from "bullmq";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { activities } from "@opentab/db/schema";
import { recordActivity } from "@/lib/activities/record";
import {
  recordShareEvent,
  SHARE_EVENT,
} from "@/lib/accountant-package/share-audit";
import { runAllSteps } from "@/lib/jobs/run-steps";
import { defineOrgJob, defineSystemJob } from "@/lib/jobs/define-job";
import { orgPayloadSchema } from "@/lib/jobs/define-job";
import path from "node:path";
import { createRequire } from "node:module";
import { createLogger, redactRemote, withoutQueryText } from "@/lib/logging";

// An invented name for the checks below.
const NAME = "Zephyrine Quokka Holdings";
const ORG = "11111111-1111-4111-8111-111111111111";
const ENTITY = "22222222-2222-4222-8222-222222222222";

let db: TestDatabase;
let teardown: () => Promise<void>;
let lines: string[];

/** The error a failing insert gives. */
async function failedInsert(): Promise<Error> {
  try {
    await db.insert(activities).values({
      orgId: ORG,
      entityType: "invoice",
      entityId: ENTITY,
      type: "invoice.sent",
      payload: { label: NAME },
    });
  } catch (err) {
    return err as Error;
  }
  throw new Error("the insert should have failed");
}

beforeAll(async () => {
  const test = await createTestDb();
  db = test.db;
  holder.db = db;
  teardown = test.teardown;
});
afterAll(async () => teardown());

beforeEach(() => {
  lines = [];
  const keep = (...args: unknown[]) => void lines.push(args.join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
});
afterEach(() => vi.restoreAllMocks());

const output = () => lines.join("\n");

describe("a failed insert in the log", () => {
  it("the raw error holds the invented name, so the checks below mean something", async () => {
    const err = await failedInsert();
    expect(err.message).toContain(NAME);
    expect(err.message).toContain("Failed query:");
  });

  it("recordActivity logs name, SQLSTATE and constraint, not the query text", async () => {
    await recordActivity({
      orgId: ORG,
      entityType: "invoice",
      entityId: ENTITY,
      userId: null,
      type: "invoice.sent",
      payload: { label: NAME },
    });
    expect(output()).not.toContain(NAME);
    expect(output()).toContain("23503");
    expect(output()).toContain("activities_org_id_organisation_id_fk");
    expect(output()).toContain(ORG);
  });

  it("recordShareEvent keeps the package id and the code", async () => {
    await recordShareEvent({
      orgId: ORG,
      packageId: ENTITY,
      userId: null,
      type: SHARE_EVENT.OPENED,
      payload: { label: NAME },
    });
    expect(output()).not.toContain(NAME);
    expect(output()).toContain("23503");
    expect(output()).toContain(ENTITY);
  });

  it("runAllSteps logs the step and the code", async () => {
    const err = await failedInsert();
    await expect(
      runAllSteps([() => Promise.reject(err)]),
    ).rejects.toBeDefined();
    expect(output()).not.toContain(NAME);
    expect(output()).toContain('"step":1');
    expect(output()).toContain("23503");
  });

  it("forEachOrg logs the organisation and the code", async () => {
    const err = await failedInsert();
    const handler = defineSystemJob("q", async ({ forEachOrg }) =>
      forEachOrg([ORG], async () => Promise.reject(err)),
    );
    await handler({ id: "1", data: {} } as unknown as Job);
    expect(output()).not.toContain(NAME);
    expect(output()).toContain(ORG);
    expect(output()).toContain("23503");
  });

  it("an error that is not from the database keeps its message", () => {
    createLogger("t").error("failed", { err: new TypeError("socket closed") });
    expect(output()).toContain("socket closed");
    expect(output()).toContain("TypeError");
  });
});

describe("the safety net on the local output", () => {
  it("cuts a query text in nested data, a stack and a cause", () => {
    const withQuery = `Error: Failed query: insert ... ${NAME}\n    at x`;
    createLogger("t").error("failed", {
      stack: withQuery,
      nested: { list: [{ cause: withQuery }] },
      other: "kept",
    });
    expect(output()).not.toContain(NAME);
    expect(output()).toContain("Failed query");
    expect(output()).toContain("kept");
  });
});

describe("the error a job throws", () => {
  it("carries the code and constraint, and no query text, in message and stack", async () => {
    const err = await failedInsert();
    const handler = defineOrgJob("q", orgPayloadSchema, async () => {
      throw err;
    });
    const thrown = (await handler({
      id: "1",
      data: { orgId: ORG },
    } as unknown as Job).catch((e: unknown) => e)) as Error;
    expect(thrown.message).toContain("23503");
    expect(thrown.message).toContain("activities_org_id_organisation_id_fk");
    expect(JSON.stringify([thrown.message, thrown.stack])).not.toContain(NAME);
    expect(thrown.stack).toContain("    at ");
  });

  it("leaves other errors as they are", async () => {
    const own = new TypeError("boom");
    const handler = defineOrgJob("q", orgPayloadSchema, async () => {
      throw own;
    });
    await expect(
      handler({ id: "1", data: { orgId: ORG } } as unknown as Job),
    ).rejects.toBe(own);
  });
});

describe("the frames of a job error", () => {
  const cut = (err: Error) => withoutQueryText(err) as Error;

  it("drops lines of the message that look like frames", () => {
    for (const line of [
      `\n    at ${NAME}`,
      `\n    at ${NAME} (file.ts:1:2)`,
      `\n    at file.ts:1:2`,
    ]) {
      const err = new Error(`Failed query: insert ${line}`);
      const stack = cut(err).stack!;
      expect(stack).not.toContain(NAME);
      expect(stack).toContain("    at ");
    }
  });

  it("loses its frames when the message was changed after the error was made", () => {
    const err = new Error("Failed query: insert");
    err.stack = String(err.stack);
    err.message = `Failed query: insert ${NAME}\n    at x (a.ts:1:2)`;
    const safe = cut(err);
    expect(JSON.stringify([safe.message, safe.stack])).not.toContain(NAME);
    expect(safe.stack).not.toContain("    at ");
  });

  it("keeps only lines that are frames", () => {
    const err = new Error("Failed query: insert");
    err.stack = `${err.name}: ${err.message}\n    at f (a.ts:1:2)\n    at ${NAME}\nnote ${NAME}`;
    const stack = cut(err).stack!;
    expect(stack).toContain("a.ts:1:2");
    expect(stack).not.toContain(NAME);
  });
});

describe("what an operator still finds", () => {
  const log = createLogger("t");

  it("names the operation, table, SQLSTATE and constraint", async () => {
    log.error("failed", { err: await failedInsert() });
    expect(output()).toContain(
      "insert activities 23503 activities_org_id_organisation_id_fk",
    );
  });

  it("reads the constraint of a real driver error", () => {
    const driver = createRequire(
      path.resolve(__dirname, "../../../packages/db/package.json"),
    )("postgres") as {
      PostgresError: new (x: object) => Error;
    };
    const err = new driver.PostgresError({
      message: `invalid input syntax for type date: "${NAME}"`,
      code: "22007",
      constraint_name: "invoices_date_chk",
    });
    log.error("failed", { err });
    expect(output()).not.toContain(NAME);
    expect(output()).toContain("22007 invoices_date_chk");
    const job = withoutQueryText(err) as Error;
    expect(job.message).not.toContain(NAME);
    expect(job.message).toContain("22007 invoices_date_chk");
    expect(job).toMatchObject({
      code: "22007",
      constraint: "invoices_date_chk",
    });
  });

  it("keeps the SQLSTATE of a wrapper around a database error", () => {
    const err = new Error(NAME, { cause: { code: "40001" } });
    log.error("failed", { err });
    expect(output()).toContain("40001");
    expect(output()).not.toContain(NAME);
  });

  it("gives the codes of the parts of an AggregateError", () => {
    const parts = [
      Object.assign(new Error(NAME), { code: "23505" }),
      Object.assign(new Error(NAME), { code: "ECONNREFUSED" }),
    ];
    log.error("failed", { err: new AggregateError(parts, NAME) });
    expect(output()).toContain("23505,ECONNREFUSED");
    expect(output()).not.toContain(NAME);
  });

  it("keeps the path and code of a system error", () => {
    for (const code of ["EPERM", "EBUSY", "EPIPE"]) {
      lines = [];
      const err = Object.assign(new Error(`${code}: open 'C:/x/a.pdf'`), {
        code,
      });
      log.error("failed", { err });
      expect(output()).toContain("C:/x/a.pdf");
      expect(output()).toContain(`"errorCode":"${code}"`);
    }
  });

  it("handles an error under any key, also nested", async () => {
    const err = await failedInsert();
    log.error("failed", { error: err, nested: { cause: err } });
    expect(output()).not.toContain(NAME);
    expect(output()).toContain("23503");
  });

  it("keeps a long constraint name in the remote record", () => {
    const error =
      "insert activities 23503 activities_org_id_organisation_id_fk";
    expect(redactRemote("failed", { error }).attributes.error).toBe(error);
  });

  it("keeps the frames of a path with parentheses", () => {
    const err = new Error("Failed query: select 1");
    err.stack = `${err.name}: ${err.message}\n    at f (C:/Program Files (x86)/app/(app)/a.ts:1:2)`;
    expect((withoutQueryText(err) as Error).stack).toContain(
      "app/(app)/a.ts:1:2",
    );
  });

  it("throws an org sweep error without the query text", async () => {
    const err = await failedInsert();
    const handler = defineSystemJob("q", async () => {
      throw err;
    });
    const thrown = (await handler({
      id: "1",
      data: {},
    } as unknown as Job).catch((e: unknown) => e)) as Error;
    expect(thrown.message).toContain("23503");
    expect(JSON.stringify([thrown.message, thrown.stack])).not.toContain(NAME);
  });
});
