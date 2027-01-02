/**
 * The bill capabilities on real PostgreSQL, on several connections as
 * opentab_app: two saves over one version, and a save that moves the payment
 * against a void with its payment. A third connection holds the payment and
 * the bill until every call waits for them, so the overlap is forced. Runs
 * only with TENANCY_PG=1 (see tenancy.pg.test.ts); CI fails the file there when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  documents,
  organisations,
  paymentAllocations,
  payments,
  users,
} from "@opentab/db/schema";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { ctxFor, ORG, USER } from "../helpers/capability-fixtures";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `bill_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;
let contactId: string;

const execute = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("bill", { surfaces: ["web", "agent", "mcp"] }),
  ] as never),
);
const call = (name: string, input: unknown) =>
  execute(
    name,
    input,
    ctxFor(pool as unknown as Db, {
      channel: "web",
      idempotencyKey: randomUUID(),
    }),
  );
type Result = Awaited<ReturnType<typeof call>>;
type Bill = { id: string; version: string };
const data = (r: Result) => (r.ok ? (r.data as Bill) : undefined);

/** A bill of 62.00, paid in full on 2026-03-12. */
async function paidBill(): Promise<Bill> {
  const r = await call("create_bill", {
    issueDate: "2026-03-10",
    currencyCode: "EUR",
    contactId,
    paidOn: "2026-03-12",
    lines: [
      {
        name: "Goods",
        quantity: "1",
        unitPrice: "50",
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
      },
    ],
  });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return data(r)!;
}

/** Waits until `n` sessions queue behind the locks of the connection `pid`. */
const queued = (pid: number, n: number) =>
  vi.waitFor(
    async () =>
      expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(n),
    { timeout: 10_000, interval: 50 },
  );

/** Holds the payment and the bill from a third connection until `calls` statements wait for them, then lets them go. */
async function overlapped(
  billId: string,
  calls: number,
  start: () => Promise<Result[]>,
): Promise<Result[]> {
  let started!: Promise<Result[]>;
  await owner.transaction(async (tx) => {
    await tx
      .select({ id: payments.id })
      .from(payments)
      .innerJoin(
        paymentAllocations,
        eq(paymentAllocations.paymentId, payments.id),
      )
      .where(
        and(eq(payments.orgId, ORG), eq(paymentAllocations.documentId, billId)),
      )
      .for("update", { of: payments });
    await tx
      .select()
      .from(documents)
      .where(eq(documents.id, billId))
      .for("update");
    const pid = await backendPid(tx);
    started = start();
    await queued(pid, calls);
  });
  return started;
}

const livePayments = async (billId: string) =>
  (
    await owner
      .select({ payment: payments })
      .from(payments)
      .innerJoin(
        paymentAllocations,
        eq(paymentAllocations.paymentId, payments.id),
      )
      .where(eq(paymentAllocations.documentId, billId))
  )
    .map((r) => r.payment)
    .filter((p) => !p.voidedAt);

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("bill capabilities on several connections", () => {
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
    pool = createDb(url.toString(), { max: 8 });
    await owner.insert(organisations).values(
      testOrg({
        id: ORG,
        name: "Org",
        slug: "bill-pg",
        defaultCurrency: "EUR",
      }),
    );
    await owner
      .insert(users)
      .values({ id: USER, email: "bill-pg@example.test", name: "User" });
    [{ id: contactId }] = await owner
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Supplier", company: "Supplier" })
      .returning({ id: contacts.id });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("two saves over one version at once: one passes, the other is changed elsewhere and writes nothing; a save with the current version then passes", async () => {
    const bill = await paidBill();
    const both = await overlapped(bill.id, 2, () =>
      Promise.all([
        call("update_bill", {
          id: bill.id,
          notes: "one",
          version: bill.version,
        }),
        call("update_bill", {
          id: bill.id,
          notes: "two",
          version: bill.version,
        }),
      ]),
    );
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const lost = both.find((r) => !r.ok)!;
    expect(!lost.ok && lost.error.code).toBe("conflict");
    const winner = both.find((r) => r.ok)!;
    const [row] = await owner
      .select()
      .from(documents)
      .where(eq(documents.id, bill.id));
    expect(row.notes).toBe(
      winner.ok ? (winner.data as { notes: string }).notes : "",
    );
    // The loser reads again and saves with the version it was given.
    const again = await call("update_bill", {
      id: bill.id,
      notes: "three",
      version: data(winner)!.version,
    });
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(await livePayments(bill.id)).toHaveLength(1);
  }, 30_000);

  it("a new payment day against a void with its payment, at once: no deadlock, one winner, a consistent end", async () => {
    const bill = await paidBill();
    const both = await overlapped(bill.id, 2, () =>
      Promise.all([
        call("update_bill", { id: bill.id, paidOn: "2026-03-20" }),
        call("void_bill", { id: bill.id, withPayment: true }),
      ]),
    );
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const [row] = await owner
      .select()
      .from(documents)
      .where(eq(documents.id, bill.id));
    const live = await livePayments(bill.id);
    if (row.status === "void") expect(live).toHaveLength(0);
    else {
      expect(live.map((p) => p.paidOn)).toEqual(["2026-03-20"]);
    }
  }, 30_000);

  it("two different payment days at once leave exactly one payment and no internal error", async () => {
    const bill = await paidBill();
    const both = await overlapped(bill.id, 2, () =>
      Promise.all([
        call("update_bill", { id: bill.id, paidOn: "2026-03-20" }),
        call("update_bill", { id: bill.id, paidOn: "2026-03-25" }),
      ]),
    );
    // One passes; the other reads again (changed elsewhere), never an internal error.
    expect(both.some((r) => r.ok)).toBe(true);
    for (const r of both) {
      if (!r.ok) expect(r.error.code).toBe("conflict");
    }
    const live = await livePayments(bill.id);
    expect(live).toHaveLength(1);
    expect(["2026-03-20", "2026-03-25"]).toContain(live[0].paidOn);
  }, 30_000);
});
