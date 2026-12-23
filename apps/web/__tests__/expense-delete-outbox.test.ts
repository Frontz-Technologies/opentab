import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { systemRoleDb } from "./helpers/system-role-db";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments, expenses, jobOutbox } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, getSessionMock, enqueueMock, hook } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  enqueueMock: vi.fn(),
  hook: { duringDelete: null as null | ((tx: unknown) => Promise<void>) },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: enqueueMock }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/fx", () => ({ getFxRateWithFallback: vi.fn() }));
// Lets a test add a file in the middle of the delete transaction.
vi.mock("@/lib/documents", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/documents")>();
  return {
    ...orig,
    markSourceRecordsDeleted: async (tx: never, ...rest: unknown[]) => {
      await hook.duringDelete?.(tx);
      return (
        orig.markSourceRecordsDeleted as (...a: unknown[]) => Promise<unknown>
      )(tx, ...rest);
    },
  };
});
import { deleteExpense } from "@/app/(app)/expenses/actions";
import { drainOutbox } from "@/lib/jobs/outbox";

type TestDb = typeof dbHolder.current;

let teardown: () => Promise<void> | void;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  orgA = await seedOrg(ctx.db, "del-a");
  orgB = await seedOrg(ctx.db, "del-b");
});

afterAll(async () => {
  await teardown?.();
});

beforeEach(async () => {
  enqueueMock.mockReset();
  hook.duringDelete = null;
  getSessionMock.mockResolvedValue({
    user: { id: "u1" },
    org: { id: orgA },
    role: "owner",
  });
  await dbHolder.current.delete(jobOutbox);
});

const db = () => dbHolder.current;

async function attach(
  dbx: TestDb,
  expenseId: string,
  orgId: string,
  name: string,
) {
  await dbx.insert(expenseAttachments).values({
    expenseId,
    filePath: `${orgId}/expenses/${name}`,
    fileName: name,
    mimeType: "application/pdf",
    fileSize: 10,
    fileHash: name.padEnd(64, "0"),
  });
}

const outboxRows = () => db().select().from(jobOutbox);

describe("deleteExpense outbox", () => {
  it("Redis down: delete succeeds, keeps one outbox row, and the drain later queues it", async () => {
    enqueueMock.mockRejectedValue(new Error("Job queue is unavailable"));
    const expense = await seedExpense(db(), orgA);
    await attach(db(), expense.id, orgA, "a.pdf");
    await attach(db(), expense.id, orgA, "b.pdf");
    const paths = [`${orgA}/expenses/a.pdf`, `${orgA}/expenses/b.pdf`].sort();

    expect(await deleteExpense(expense.id)).toEqual({ success: true });
    expect(
      await db().select().from(expenses).where(eq(expenses.id, expense.id)),
    ).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();

    const rows = await outboxRows();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.orgId).toBe(orgA);
    expect(row.queue).toBe("delete-expense-files");
    const payload = row.payload as {
      orgId: string;
      expenseId: string;
      filePaths: string[];
    };
    expect(payload.orgId).toBe(orgA);
    expect(payload.expenseId).toBe(expense.id);
    expect([...payload.filePaths].sort()).toEqual(paths);

    enqueueMock.mockResolvedValue({ id: "j" });
    const result = await drainOutbox();
    expect(result.sent).toBe(1);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock).toHaveBeenCalledWith("delete-expense-files", payload, {
      jobId: row.id,
    });
    expect(await outboxRows()).toHaveLength(0);
  });

  it("a file attached during the delete is not missed", async () => {
    const expense = await seedExpense(db(), orgA);
    await attach(db(), expense.id, orgA, "first.pdf");
    hook.duringDelete = async (tx) => {
      await attach(tx as TestDb, expense.id, orgA, "second.pdf");
    };

    expect(await deleteExpense(expense.id)).toEqual({ success: true });
    const rows = await outboxRows();
    expect(rows).toHaveLength(1);
    const payload = rows[0]!.payload as { filePaths: string[] };
    expect([...payload.filePaths].sort()).toEqual([
      `${orgA}/expenses/first.pdf`,
      `${orgA}/expenses/second.pdf`,
    ]);
  });

  it("no attachments: no outbox row", async () => {
    const expense = await seedExpense(db(), orgA);
    expect(await deleteExpense(expense.id)).toEqual({ success: true });
    expect(await outboxRows()).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("another org's expense: not found, nothing changes", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgB },
      role: "owner",
    });
    const expense = await seedExpense(db(), orgA);
    await attach(db(), expense.id, orgA, "a.pdf");

    expect(await deleteExpense(expense.id)).toEqual({
      success: false,
      error: "Expense not found",
    });
    expect(
      await db().select().from(expenses).where(eq(expenses.id, expense.id)),
    ).toHaveLength(1);
    expect(await outboxRows()).toHaveLength(0);
  });

  it("unknown id: not found, no outbox row", async () => {
    expect(await deleteExpense(crypto.randomUUID())).toEqual({
      success: false,
      error: "Expense not found",
    });
    expect(await outboxRows()).toHaveLength(0);
  });
});
