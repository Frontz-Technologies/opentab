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
import { createLogger, withoutQueryText } from "@/lib/logging";

// A name nobody else would write: it must not reach any output.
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
