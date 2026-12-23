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

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, registry } from "@/lib/capabilities";
import { createThread } from "@/lib/ai-threads";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const A = "user-a";
const B = "user-b";
const THREAD_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const THREAD_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  for (const id of [A, B]) {
    await db
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: id });
  }
  const orgId = ctxFor(db).principal.orgId;
  await createThread(orgId, A, THREAD_A, "Mine", db);
  await createThread(orgId, B, THREAD_B, "Theirs", db);
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

const asUser = (userId: string) => {
  const ctx = ctxFor(db);
  return { ...ctx, principal: { ...ctx.principal, userId } };
};

describe("assistant threads, as the runtime role", () => {
  it("lists only the caller's threads, not another user's in the same organisation", async () => {
    const r = await execute("list_ai_threads", {}, asUser(A));
    expect(r.ok).toBe(true);
    const ids = r.ok
      ? (r.data as { threads: { id: string }[] }).threads.map((t) => t.id)
      : [];
    expect(ids).toEqual([THREAD_A]);
  });

  it("gives not_found for another user's thread, on read and on delete", async () => {
    const read = await execute("get_ai_thread", { id: THREAD_B }, asUser(A));
    expect(read.ok === false && read.error.code).toBe("not_found");
    const del = await execute("delete_ai_thread", { id: THREAD_B }, asUser(A));
    expect(del.ok === false && del.error.code).toBe("not_found");
    const still = await execute("get_ai_thread", { id: THREAD_B }, asUser(B));
    expect(still.ok).toBe(true);
  });

  it("deletes the caller's own thread", async () => {
    const del = await execute("delete_ai_thread", { id: THREAD_A }, asUser(A));
    expect(del.ok).toBe(true);
    const gone = await execute("get_ai_thread", { id: THREAD_A }, asUser(A));
    expect(gone.ok === false && gone.error.code).toBe("not_found");
  });
});
