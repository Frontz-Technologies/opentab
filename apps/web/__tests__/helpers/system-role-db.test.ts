import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { contacts } from "@opentab/db/schema";
import { systemRoleDb } from "./system-role-db";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(() => teardown());

// `contacts` is a table opentab_system has no grant on: each statement kind must be refused.
describe("systemRoleDb runs every statement as opentab_system", () => {
  const orgId = "11111111-1111-4111-8111-111111111111";
  it.each([
    ["select", (s: typeof db) => s.select().from(contacts)],
    [
      "insert",
      (s: typeof db) => s.insert(contacts).values({ orgId, displayName: "x" }),
    ],
    ["update", (s: typeof db) => s.update(contacts).set({ displayName: "y" })],
    ["delete", (s: typeof db) => s.delete(contacts)],
  ])("refuses a %s without a grant", async (_kind, run) => {
    const err = await Promise.resolve(run(systemRoleDb(db))).then(
      () => null,
      (e: Error & { cause?: Error }) => e,
    );
    expect(err?.cause?.message).toMatch(/permission denied/i);
  });

  it("leaves the owner connection as it was after a statement", async () => {
    await expect(systemRoleDb(db).select().from(contacts)).rejects.toThrow();
    await expect(db.select().from(contacts)).resolves.toEqual([]);
  });
});
