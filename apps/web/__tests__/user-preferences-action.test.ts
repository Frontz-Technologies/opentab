import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { userPreferences, users } from "@opentab/db/schema";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));

import { upsertUserPreferences } from "@/lib/actions/user-preferences";

// A server action can be called with any body, so some tests send more than
// the type allows.
const upsertFromClient = upsertUserPreferences as (
  input: unknown,
) => ReturnType<typeof upsertUserPreferences>;

const ME = "user-me";
const OTHER = "user-other";

describe("upsertUserPreferences", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const testDb = await createTestDb();
    dbHolder.current = testDb.db;
    teardown = testDb.teardown;
    const now = new Date();
    await dbHolder.current.insert(users).values(
      [ME, OTHER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
  });

  afterAll(async () => teardown());

  beforeEach(async () => {
    await dbHolder.current.delete(userPreferences);
    getSessionMock.mockResolvedValue({
      user: { id: ME },
      org: { id: "o1" },
      role: "owner",
    });
  });

  const rows = () => dbHolder.current.select().from(userPreferences);

  it("saves every preference field", async () => {
    const input = {
      locale: "el",
      dateFormat: "YYYY-MM-DD",
      numberFormat: "us",
      notifyInvoicePaid: false,
      notifyExpenseApproved: false,
      theme: "light",
      density: "compact",
    };
    await upsertUserPreferences(input);
    const [row] = await rows();
    expect(row).toMatchObject({ ...input, userId: ME });

    await upsertUserPreferences({ theme: "dark", locale: "es" });
    const [updated] = await rows();
    expect(updated).toMatchObject({ ...input, theme: "dark", locale: "es" });
  });

  it("ignores fields that are not preferences", async () => {
    await upsertFromClient({
      theme: "light",
      userId: OTHER,
      id: "11111111-1111-4111-8111-111111111111",
    });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ userId: ME, theme: "light" });
    expect(all[0]!.id).not.toBe("11111111-1111-4111-8111-111111111111");

    await upsertFromClient({ userId: OTHER, density: "compact" });
    const stored = await dbHolder.current
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, OTHER));
    expect(stored).toHaveLength(0);
    expect((await rows())[0]!.density).toBe("compact");
  });

  it("returns the forbidden result and saves nothing for a role without self.manage", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: ME },
      org: { id: "o1" },
      role: "nobody",
    });
    expect(await upsertUserPreferences({ theme: "light" })).toEqual({
      success: false,
      error: "forbidden",
    });
    expect(await rows()).toHaveLength(0);
  });

  it("refuses a value of the wrong type and saves nothing", async () => {
    await expect(upsertFromClient({ theme: 123 })).rejects.toThrow();
    await expect(
      upsertFromClient({ notifyInvoicePaid: "yes" }),
    ).rejects.toThrow();
    expect(await rows()).toHaveLength(0);
  });
});
