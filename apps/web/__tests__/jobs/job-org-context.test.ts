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

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: logError }),
}));

import { UnrecoverableError, type Job } from "bullmq";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  defineOrgJob,
  defineSystemJob,
  orgPayloadSchema,
} from "@/lib/jobs/define-job";
import { setSharedDb } from "../helpers/shared-db-mock";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

let db: Db;
let raw: TestDatabase;
let teardown: () => Promise<void>;

function run<R>(handler: (job: Job) => Promise<R>, data: unknown): Promise<R> {
  return handler({ id: "1", data } as unknown as Job);
}

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  await db
    .insert(organisations)
    .values([
      testOrg({ id: ORG_A, name: "a", slug: "a", defaultCurrency: "EUR" }),
      testOrg({ id: ORG_B, name: "b", slug: "b", defaultCurrency: "EUR" }),
    ]);
  await db.insert(contacts).values([
    { orgId: ORG_A, displayName: "A contact" },
    { orgId: ORG_B, displayName: "B contact" },
  ]);
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(() => {
  logError.mockClear();
  return asRole(raw, "opentab_app");
});
afterEach(() => resetRole(raw));

describe("defineOrgJob", () => {
  it.each([
    ["is missing", {}],
    ["is not a uuid", { orgId: "not-a-uuid" }],
  ])("fails without retrying when orgId %s", async (_label, data) => {
    const handlerSpy = vi.fn(async () => "ok");
    const handler = defineOrgJob("q", orgPayloadSchema, handlerSpy);
    const spies = (["select", "transaction", "execute"] as const).map((m) =>
      vi.spyOn(db, m),
    );
    await expect(run(handler, data)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      "jobs.missing_org",
      expect.objectContaining({ queue: "q", jobId: "1" }),
    );
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("reads only its organisation", async () => {
    const handler = defineOrgJob("q", orgPayloadSchema, async (_d, ctx) => {
      const rows = await ctx.inOrg((tx) => tx.select().from(contacts), {
        base: db,
      });
      return rows.map((r) => r.displayName);
    });
    expect(await run(handler, { orgId: ORG_A })).toEqual(["A contact"]);
  });
  it("ignores an orgId option and stays in its own organisation", async () => {
    const handler = defineOrgJob("q", orgPayloadSchema, async (_d, ctx) => {
      const rows = await ctx.inOrg((tx) => tx.select().from(contacts), {
        base: db,
        orgId: ORG_B,
      } as never);
      return rows.map((r) => r.displayName);
    });
    expect(await run(handler, { orgId: ORG_A })).toEqual(["A contact"]);
  });
});

describe("defineSystemJob", () => {
  it("gives the handler no inOrg", async () => {
    const handlerSpy = vi.fn(async (_ctx: object) => undefined);
    await run(defineSystemJob("q", handlerSpy), {});
    const arg = handlerSpy.mock.calls[0][0];
    expect(Object.keys(arg).sort()).toEqual(["forEachOrg", "job", "system"]);
    expect("inOrg" in arg).toBe(false);
  });

  it("continues the fan-out after one organisation throws", async () => {
    const seen: string[] = [];
    const handler = defineSystemJob("q", (ctx) =>
      ctx.forEachOrg([ORG_A, ORG_B], async (orgId) => {
        if (orgId === ORG_A) throw new Error("boom");
        seen.push(orgId);
      }),
    );
    expect(await run(handler, {})).toEqual({ failed: [ORG_A] });
    expect(seen).toEqual([ORG_B]);
    expect(logError).toHaveBeenCalledWith(
      "jobs.org_failed",
      expect.objectContaining({ orgId: ORG_A }),
    );
  });
});

describe("the app role", () => {
  it("fails in a shared query outside inOrg", async () => {
    await expect(db.select().from(contacts)).rejects.toThrow();
  });
});
