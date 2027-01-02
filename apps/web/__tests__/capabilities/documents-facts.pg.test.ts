/**
 * The preview reads under the row lock, so "before" shows what a holder of that lock changed.
 * Real PostgreSQL only (TENANCY_PG=1, see tenancy.pg.test.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { documents, organisations, users } from "@opentab/db/schema";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { ctxFor, ORG, USER } from "../helpers/capability-fixtures";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `facts_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;

const execute = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("bill", { surfaces: ["web"] }),
    ...paymentCapabilities({ surfaces: ["web"] }),
  ] as never),
);
const ctx = () =>
  ctxFor(pool as unknown as Db, {
    channel: "web",
    idempotencyKey: randomUUID(),
  });

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("document previews on several connections", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "pg-test-secret";
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 4 });
    await owner.insert(organisations).values(
      testOrg({
        id: ORG,
        name: "Org",
        slug: "facts-pg",
        defaultCurrency: "EUR",
      }),
    );
    await owner
      .insert(users)
      .values({ id: USER, email: "facts-pg@example.test", name: "User" });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("a preview that waits for the row shows the row as the other writer left it", async () => {
    const made = await execute(
      "create_bill",
      {
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier SA",
        lines: [{ name: "Goods", quantity: "1", unitPrice: "50", taxes: [] }],
      },
      ctx(),
    );
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const id = (made as { data: { id: string } }).data.id;
    let diff: Record<string, { before: unknown; after: unknown }> = {};
    let preview!: ReturnType<typeof execute>;
    await owner.transaction(async (tx) => {
      await tx
        .select()
        .from(documents)
        .where(eq(documents.id, id))
        .for("update");
      const pid = await backendPid(tx);
      preview = execute("update_bill", { id, notes: "mine" }, ctx(), {
        dryRun: true,
        onDiff: (d) => (diff = d as typeof diff),
      });
      await vi.waitFor(
        async () =>
          expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(1),
        { timeout: 10_000, interval: 50 },
      );
      await tx
        .update(documents)
        .set({ notes: "theirs" })
        .where(eq(documents.id, id));
    });
    expect((await preview).ok).toBe(true);
    expect(diff.notes).toEqual({ before: "theirs", after: "mine" });
  });
  it("an assistant previewing void_bill and a person voiding its payment do not end in a deadlock", async () => {
    const made = await execute(
      "create_bill",
      {
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier SA",
        paidOn: "2026-03-12",
        lines: [{ name: "Goods", quantity: "1", unitPrice: "50", taxes: [] }],
      },
      ctx(),
    );
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const id = (made as { data: { id: string } }).data.id;
    const got = await execute("get_bill", { id }, ctx());
    const paymentId = (got as { data: { payments: { paymentId: string }[] } })
      .data.payments[0].paymentId;
    let person!: ReturnType<typeof execute>;
    let preview!: ReturnType<typeof execute>;
    // The preview queues for the held bill first; the void then takes the payment and queues
    // behind it: a deadlock, unless the preview locks the payment before the bill.
    await owner.transaction(async (tx) => {
      await tx
        .select()
        .from(documents)
        .where(eq(documents.id, id))
        .for("update");
      const pid = await backendPid(tx);
      preview = execute("void_bill", { id, withPayment: true }, ctx(), {
        dryRun: true,
      });
      await vi.waitFor(
        async () =>
          expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(1),
        { timeout: 10_000, interval: 50 },
      );
      person = execute("void_payment", { id: paymentId }, ctx());
      await vi.waitFor(
        async () =>
          expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(2),
        { timeout: 10_000, interval: 50 },
      );
    });
    const [voided, previewed] = await Promise.all([person, preview]);
    expect(voided.ok, JSON.stringify(voided)).toBe(true);
    expect(previewed.ok, JSON.stringify(previewed)).toBe(true);
  });
});
