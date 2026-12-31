// runAction: the idempotency key a server action caller passes.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Db } from "@opentab/db";
import { contactCount, ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const context = vi.hoisted(() => ({ contextForWeb: vi.fn() }));
vi.mock("@/lib/capabilities/core/context", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  contextForWeb: context.contextForWeb,
}));

import { runAction } from "@/lib/capabilities/core/execute";

let db: Db;
let teardown: () => Promise<void>;

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret";
});
beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  context.contextForWeb.mockResolvedValue(ctxFor(db));
});
afterEach(() => teardown());

const input = {
  type: "client" as const,
  classification: "business" as const,
  company: "Acme",
};

describe("runAction", () => {
  it("records one change for two calls with the same key", async () => {
    const first = await runAction("create_contact", input, {
      idempotencyKey: "pay-1",
    });
    const second = await runAction("create_contact", input, {
      idempotencyKey: "pay-1",
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect(second.ok && second.data).toEqual(first.ok && first.data);
    expect(await contactCount(db)).toBe(1);
  });

  it("records a change for each key", async () => {
    const first = await runAction("create_contact", input, {
      idempotencyKey: "pay-1",
    });
    const second = await runAction("create_contact", input, {
      idempotencyKey: "pay-2",
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(await contactCount(db)).toBe(2);
  });

  it("sends no key when the caller gives none", async () => {
    const first = await runAction("create_contact", input);
    const second = await runAction("create_contact", input);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.replayed).toBeUndefined();
    expect(second.replayed).toBeUndefined();
    expect(await contactCount(db)).toBe(2);
  });
});
