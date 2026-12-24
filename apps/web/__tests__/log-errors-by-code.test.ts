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
import { drizzle } from "drizzle-orm/pglite";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { QueryError } from "@opentab/db/query-error";
import * as dbSchema from "@opentab/db/schema";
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
import { createLogger, redactRemote } from "@/lib/logging";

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
  it("the driver's own error holds the invented name, so the checks below mean something", async () => {
    const raw = drizzle(db.$client, { schema: dbSchema });
    const err = await raw
      .insert(activities)
      .values({
        orgId: ORG,
        entityType: "invoice",
        entityId: ENTITY,
        type: "invoice.sent",
        payload: { label: NAME },
      })
      .catch((e: Error) => e);
    expect((err as Error).message).toContain(NAME);
    expect((err as Error).message).toContain("Failed query:");
  });

  it("createDb's error is a QueryError that holds no name", async () => {
    const err = await failedInsert();
    expect(err).toBeInstanceOf(QueryError);
    expect(err.message).not.toContain(NAME);
    expect(err.stack).not.toContain(NAME);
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

describe("the stack of a failed query", () => {
  it("names the function that made the call, and holds no value", async () => {
    const err = await failedInsert();
    expect(err.stack).toContain("    at ");
    expect(err.stack).toContain("failedInsert");
    expect(err.stack).not.toContain(NAME);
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

  it("keeps the operation of a QueryError that came from a bare driver error", () => {
    const err = new QueryError({
      operation: "insert activities",
      code: "23503",
      constraint: "activities_org_id_organisation_id_fk",
    });
    log.error("failed", { err });
    expect(output()).toContain(
      "insert activities 23503 activities_org_id_organisation_id_fk",
    );
    expect(output()).toContain("QueryError");
  });

  it("keeps the operation, code and constraint of a QueryError that an app error wraps", () => {
    const cause = new QueryError({
      operation: "update contacts",
      code: "23505",
      constraint: "contacts_vat_uq",
    });
    log.error("failed", { err: new Error("save failed", { cause }) });
    expect(output()).toContain("update contacts 23505 contacts_vat_uq");
  });

  it("logs the server's text of a refused permission, which names no value", () => {
    const err = new QueryError({
      operation: "select contacts",
      code: "42501",
      reason: "permission denied for table contacts",
    });
    log.error("failed", { err });
    expect(output()).toContain("select contacts 42501");
    expect(output()).toContain("permission denied for table contacts");
  });

  it("reads `reason` only from a QueryError, not from any error in the chain", () => {
    const cause = Object.assign(new Error("db refused"), {
      code: "23505",
      reason: "Key (email)=(zephyrine.quokka@invented.example) already exists",
    });
    log.error("failed", { err: new Error("save failed", { cause }) });
    expect(output()).not.toContain("zephyrine.quokka");
  });

  it("keeps a driver code that is not a SQLSTATE", () => {
    const err = new QueryError({
      operation: "insert contacts",
      code: "ECONNREFUSED",
    });
    log.error("failed", { err });
    expect(output()).toContain('"error":"insert contacts ECONNREFUSED"');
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
