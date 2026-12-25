/**
 * The sale capabilities on real PostgreSQL, on several connections as
 * opentab_app: credits issued at once over one invoice and over two invoices
 * listed in opposite order, issue and send twice at once. A third connection
 * holds the rows until every call waits for them, so the overlap is forced.
 * Runs only with TENANCY_PG=1 (see tenancy.pg.test.ts); CI fails the file there
 * when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  documentLinks,
  documentSeries,
  documents,
  jobOutbox,
  organisations,
  users,
} from "@opentab/db/schema";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { ctxFor, ORG, USER } from "../helpers/capability-fixtures";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `sale_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;
let contactId: string;

const execute = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("invoice", {
      surfaces: ["web", "agent", "mcp"],
    }),
    ...documentKindCapabilities("credit_note", {
      surfaces: ["web", "agent", "mcp"],
    }),
  ] as never),
);
const call = (name: string, input: unknown) =>
  execute(
    name,
    input,
    ctxFor(pool as unknown as Db, {
      channel: "agent",
      idempotencyKey: randomUUID(),
    }),
  );
type Result = Awaited<ReturnType<typeof call>>;
const id = (r: Result) => (r.ok ? (r.data as { id: string }).id : "");

const sale = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId,
  lines: [
    {
      name: "Work",
      quantity: "1",
      unitPrice: "100",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
  ...over,
});
/** An issued invoice of 124.00. */
async function invoice(): Promise<string> {
  const r = await call("create_issued_invoice", sale());
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return id(r);
}
async function draftCredit(
  price: string,
  credits: { documentId: string; amount: string }[],
): Promise<string> {
  const r = await call(
    "create_credit_note",
    sale({
      reason: "return",
      lines: [{ name: "Back", quantity: "1", unitPrice: price, taxes: [] }],
      credits,
    }),
  );
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return id(r);
}

const waitingForUpdate = async () => {
  const [row] = await owner.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
      where datname = current_database() and state = 'active'
        and wait_event_type = 'Lock' and query ilike '%for update%'`,
  );
  return row.n;
};

/** Holds the rows from a third connection until `calls` statements wait for them, then lets them go. */
async function overlapped(
  rows: string[],
  calls: number,
  start: () => Promise<Result[]>,
): Promise<Result[]> {
  let started!: Promise<Result[]>;
  await owner.transaction(async (tx) => {
    await tx.execute(
      sql`select id from document where id in (${sql.join(
        rows.map((r) => sql`${r}`),
        sql`, `,
      )}) order by id for update`,
    );
    started = start();
    await vi.waitFor(
      async () =>
        expect(await waitingForUpdate()).toBeGreaterThanOrEqual(calls),
      { timeout: 10_000, interval: 50 },
    );
  });
  return started;
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("sale capabilities on several connections", () => {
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
    await owner.insert(organisations).values({
      id: ORG,
      name: "Org",
      slug: "sale-pg",
      defaultCurrency: "EUR",
    });
    await owner
      .insert(users)
      .values({ id: USER, email: "sale-pg@example.test", name: "User" });
    [{ id: contactId }] = await owner
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client" })
      .returning({ id: contacts.id });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("T-14 two credits of 70.00 and 60.00 issued at once over a 124.00 invoice: one passes, the other is refused with what is left", async () => {
    const a = await invoice();
    const big = await draftCredit("70", [{ documentId: a, amount: "70.00" }]);
    const small = await draftCredit("60", [{ documentId: a, amount: "60.00" }]);
    const both = await overlapped([a], 2, () =>
      Promise.all([
        call("issue_credit_note", { id: big }),
        call("issue_credit_note", { id: small }),
      ]),
    );
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const lost = both.find((r) => !r.ok)!;
    expect(!lost.ok && lost.error.code).toBe("invalid_state");
    const left = !lost.ok
      ? lost.error.issues?.find((i) => i.path === "remaining")?.message
      : undefined;
    // 70.00 won: 54.00 left; 60.00 won: 64.00 left.
    expect(["54.00", "64.00"]).toContain(left);
    expect(left).toBe(both[0].ok ? "54.00" : "64.00");
    const [stored] = await owner
      .select()
      .from(documents)
      .where(eq(documents.id, both[0].ok ? big : small));
    expect(stored.status).toBe("issued");
  }, 30_000);

  it("T-14 two credits over two invoices, listed in opposite order, issue at once without a deadlock", async () => {
    const a = await invoice();
    const b = await invoice();
    const first = await draftCredit("90", [
      { documentId: a, amount: "60.00" },
      { documentId: b, amount: "30.00" },
    ]);
    const second = await draftCredit("90", [
      { documentId: b, amount: "30.00" },
      { documentId: a, amount: "60.00" },
    ]);
    const both = await overlapped([a, b], 2, () =>
      Promise.all([
        call("issue_credit_note", { id: first }),
        call("issue_credit_note", { id: second }),
      ]),
    );
    expect(
      both.map((r) => r.ok),
      JSON.stringify(both),
    ).toEqual([true, true]);
  }, 30_000);

  it("T-35 issuing twice at once gives one number; sending twice at once queues one delivery", async () => {
    const made = await call("create_invoice", sale());
    const draft = id(made);
    const issue = await overlapped([draft], 2, () =>
      Promise.all([
        call("issue_invoice", { id: draft }),
        call("issue_invoice", { id: draft }),
      ]),
    );
    expect(issue.filter((r) => r.ok)).toHaveLength(1);
    const [row] = await owner
      .select()
      .from(documents)
      .where(eq(documents.id, draft));
    expect(row.number).toEqual(expect.any(String));
    const send = await overlapped([draft], 2, () =>
      Promise.all([
        call("send_invoice", { id: draft }),
        call("send_invoice", { id: draft }),
      ]),
    );
    expect(
      send.every((r) => r.ok),
      JSON.stringify(send),
    ).toBe(true);
    const outbox = await owner
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.orgId, ORG));
    expect(
      outbox.filter(
        (r) => (r.payload as { documentId?: string }).documentId === draft,
      ),
    ).toHaveLength(1);
  }, 30_000);

  it("DA-2 two drafts that swap their invoices at once finish without a deadlock", async () => {
    const a = await invoice();
    const b = await invoice();
    const x = await draftCredit("50", [{ documentId: a, amount: "50.00" }]);
    const y = await draftCredit("50", [{ documentId: b, amount: "50.00" }]);
    const both = await overlapped([b], 2, async () => {
      // y queues on b first, then x takes what y needs while it waits for b.
      const second = call("update_credit_note", {
        id: y,
        credits: [{ documentId: a, amount: "50.00" }],
      });
      await vi.waitFor(async () =>
        expect(await waitingForUpdate()).toBeGreaterThanOrEqual(1),
      );
      const first = call("update_credit_note", {
        id: x,
        credits: [{ documentId: b, amount: "50.00" }],
      });
      return Promise.all([first, second]);
    });
    expect(
      both.map((r) => r.ok),
      JSON.stringify(both),
    ).toEqual([true, true]);
    const links = await owner.select().from(documentLinks);
    const target = (credit: string) =>
      links
        .filter((l) => l.fromDocumentId === credit)
        .map((l) => l.toDocumentId);
    expect([target(x), target(y)]).toEqual([[b], [a]]);
  }, 30_000);

  it("DA-3 the same attempt twice at once through the capability gives one document, one number, one link", async () => {
    const a = await invoice();
    const credit = (over: object) =>
      sale({
        reason: "return",
        lines: [{ name: "Back", quantity: "1", unitPrice: "24", taxes: [] }],
        credits: [{ documentId: a }],
        ...over,
      });
    // The number series must exist before the third connection holds it.
    const first = await call("create_issued_credit_note", credit({}));
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const attemptId = randomUUID();
    const input = credit({ attemptId });
    let started!: Promise<Result[]>;
    await owner.transaction(async (tx) => {
      await tx
        .select()
        .from(documentSeries)
        .where(eq(documentSeries.orgId, ORG))
        .for("update");
      started = Promise.all([
        call("create_issued_credit_note", input),
        call("create_issued_credit_note", input),
      ]);
      // One call waits for the number, the other for the first one's key.
      await vi.waitFor(
        async () => {
          const [row] = await owner.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(row.n).toBeGreaterThanOrEqual(2);
        },
        { timeout: 10_000, interval: 50 },
      );
    });
    const pair = await started;
    expect(
      pair.map((r) => r.ok),
      JSON.stringify(pair),
    ).toEqual([true, true]);
    const [one, two] = pair.map((r) =>
      r.ok
        ? (r.data as { id: string; number: string; replayed: boolean })
        : null,
    );
    expect(two!.id).toBe(one!.id);
    expect([one!.replayed, two!.replayed].sort()).toEqual([false, true]);
    const stored = await owner
      .select()
      .from(documents)
      .where(eq(documents.importIdempotencyKey, `form:${attemptId}`));
    expect(stored.map((d) => [d.id, d.number])).toEqual([
      [one!.id, one!.number],
    ]);
    const links = await owner
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, one!.id));
    expect(links).toHaveLength(1);
  }, 30_000);
});
