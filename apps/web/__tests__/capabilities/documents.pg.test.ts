/**
 * The document capabilities on real PostgreSQL, on two connections as
 * opentab_app: one key twice at once, two updates at once, two updates with one
 * version, one form attempt twice, issue against update. PGlite has one connection, so these run only with TENANCY_PG=1
 * (see tenancy.pg.test.ts); CI fails the file there when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  documentLines,
  documents,
  organisations,
  payments,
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
const ROLE = `docs_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;
let contactId: string;

const execute = createExecutor(
  defineRegistry(
    documentArea.entities,
    documentKindCapabilities("invoice", { surfaces: ["web", "agent", "mcp"] }),
  ),
);
const call = (name: string, input: unknown, key: string) =>
  execute(
    name,
    input,
    ctxFor(pool as unknown as Db, { channel: "agent", idempotencyKey: key }),
  );

const lineOf = (name: string) => ({
  name,
  quantity: "1",
  unitPrice: "10.00",
  taxes: [],
});
const lines = (name: string, count: number) =>
  Array.from({ length: count }, () => lineOf(name));
const created = (key: string) =>
  call(
    "create_invoice",
    {
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      contactId,
      lines: lines("Seed", 1),
    },
    key,
  );

/** The stored document and its lines, read as the owner: the truth the race must leave. */
async function stored(id: string) {
  const [doc] = await owner
    .select()
    .from(documents)
    .where(eq(documents.id, id));
  const rows = await owner
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, id));
  return { doc, rows };
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("document capabilities on two connections", () => {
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
    pool = createDb(url.toString(), { max: 6 });
    await owner.insert(organisations).values({
      id: ORG,
      name: "Org",
      slug: "docs-pg",
      defaultCurrency: "EUR",
    });
    await owner
      .insert(users)
      .values({ id: USER, email: "docs-pg@example.test", name: "User" });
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

  it("one key twice at once makes one document", async () => {
    const before = (
      await owner.select().from(documents).where(eq(documents.orgId, ORG))
    ).length;
    const results = await Promise.all([
      created("same-key"),
      created("same-key"),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results.filter((r) => r.ok && r.replayed)).toHaveLength(1);
    const ids = results.map((r) => (r.ok ? (r.data as { id: string }).id : ""));
    expect(ids[0]).toBe(ids[1]);
    const after = await owner
      .select()
      .from(documents)
      .where(eq(documents.orgId, ORG));
    expect(after).toHaveLength(before + 1);
  });

  it("two updates at once leave the lines of one of them and matching totals", async () => {
    const made = await created("update-race-seed");
    const id = (made as { data: { id: string } }).data.id;
    const results = await Promise.all([
      call("update_invoice", { id, lines: lines("A", 3) }, "update-a"),
      call("update_invoice", { id, lines: lines("B", 5) }, "update-b"),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    const { doc, rows } = await stored(id);
    expect(new Set(rows.map((r) => r.name)).size).toBe(1);
    expect([3, 5]).toContain(rows.length);
    expect(doc.lineNetTotal).toBe(`${rows.length * 10}.00`);
    expect(doc.payableTotal).toBe(`${rows.length * 10}.00`);
  });

  it("issuing and updating at once: the document is issued, its lines match its totals", async () => {
    const made = await created("issue-race-seed");
    const id = (made as { data: { id: string } }).data.id;
    const results = await Promise.all([
      call("issue_invoice", { id }, "issue-1"),
      call("update_invoice", { id, lines: lines("Late", 4) }, "update-late"),
    ]);
    // The update either ran first or was refused as a state; it never half-applies.
    const issue = results[0];
    const update = results[1];
    expect(issue.ok).toBe(true);
    if (!update.ok) expect(update.error.code).toBe("invalid_state");
    const { doc, rows } = await stored(id);
    expect(doc.status).toBe("issued");
    expect(doc.number).toEqual(expect.any(String));
    expect(doc.lineNetTotal).toBe(`${rows.length * 10}.00`);
    expect(rows).toHaveLength(update.ok ? 4 : 1);
  });

  it("two payments of the full amount at once: one passes, the other is refused with what remains", async () => {
    const made = await created("pay-race-seed");
    const id = (made as { data: { id: string } }).data.id;
    await call("issue_invoice", { id }, "pay-race-issue");
    const pay = (key: string) =>
      call(
        "record_payment_invoice",
        { id, paidOn: "2026-03-11", amount: "10.00" },
        key,
      );
    const waiting = async () => {
      const [row] = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity
          where datname = current_database() and state = 'active'
            and wait_event_type = 'Lock' and query ilike '%for update%'`,
      );
      return row.n;
    };
    // A third connection holds the document row until both payments are waiting for it.
    let started!: Promise<Awaited<ReturnType<typeof pay>>[]>;
    await owner.transaction(async (tx) => {
      await tx.execute(
        sql`select id from document where id = ${id} for update`,
      );
      started = Promise.all([pay("pay-a"), pay("pay-b")]);
      await vi.waitFor(
        async () => expect(await waiting()).toBeGreaterThanOrEqual(2),
        { timeout: 10_000, interval: 50 },
      );
    });
    const both = await started;
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const lost = both.find((r) => !r.ok);
    expect(lost && !lost.ok && lost.error.code).toBe("invalid_state");
    expect(
      lost &&
        !lost.ok &&
        lost.error.issues?.find((i) => i.path === "remaining"),
    ).toMatchObject({ message: "0.00" });
    const { doc } = await stored(id);
    expect(doc.paidTotal).toBe("10.00");
    const rows = await owner
      .select()
      .from(payments)
      .where(eq(payments.orgId, ORG));
    expect(rows.filter((p) => !p.voidedAt)).toHaveLength(1);
  });

  /** Statements that wait for a lock and whose text matches `like`. */
  const waitingFor = async (like: string) => {
    const [row] = await owner.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity
        where datname = current_database() and state = 'active'
          and wait_event_type = 'Lock' and query ilike ${like}`,
    );
    return row.n;
  };

  it("two updates with one version: one saves, the other is changed_elsewhere", async () => {
    const made = await created("version-seed");
    const { id, version } = (made as { data: { id: string; version: string } })
      .data;
    const update = (key: string, notes: string) =>
      call("update_invoice", { id, notes, version }, key);
    // A third connection holds the row until both updates are waiting for it.
    let started!: Promise<Awaited<ReturnType<typeof update>>[]>;
    await owner.transaction(async (tx) => {
      await tx.execute(
        sql`select id from document where id = ${id} for update`,
      );
      started = Promise.all([update("ver-a", "A"), update("ver-b", "B")]);
      await vi.waitFor(
        async () =>
          expect(await waitingFor("%for update%")).toBeGreaterThanOrEqual(2),
        { timeout: 10_000, interval: 50 },
      );
    });
    const both = await started;
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const lost = both.find((r) => !r.ok);
    expect(lost && !lost.ok && lost.error.code).toBe("conflict");
    const winner = both.findIndex((r) => r.ok) === 0 ? "A" : "B";
    expect((await stored(id)).doc.notes).toBe(winner);
  });

  it("one form attempt twice at once makes one document", async () => {
    const attemptId = randomUUID();
    const key = `form:${attemptId}`;
    const before = (
      await owner.select().from(documents).where(eq(documents.orgId, ORG))
    ).length;
    const save = (callKey: string) =>
      call(
        "create_invoice",
        {
          issueDate: "2026-03-10",
          currencyCode: "EUR",
          contactId,
          attemptId,
          lines: lines("Seed", 1),
        },
        callKey,
      );
    class Release extends Error {}
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: Promise<void>;
    let started!: Promise<Awaited<ReturnType<typeof save>>[]>;
    // A third connection holds the key in an uncommitted row: both inserts wait for it, then race.
    await new Promise<void>((ready) => {
      held = owner
        .transaction(async (tx) => {
          await tx.insert(documents).values({
            orgId: ORG,
            kind: "invoice",
            direction: "sale",
            typeCode: "380",
            origin: "manual",
            issuer: "opentab",
            status: "draft",
            issueDate: "2026-03-10",
            currencyCode: "EUR",
            exchangeRate: "1",
            amountsMode: "computed",
            contactId,
            importIdempotencyKey: key,
          });
          ready();
          await gate;
          throw new Release();
        })
        .catch((e) => {
          if (!(e instanceof Release)) throw e;
        });
    });
    started = Promise.all([save("att-a"), save("att-b")]);
    await vi.waitFor(
      async () =>
        expect(
          await waitingFor('insert into "document" %'),
        ).toBeGreaterThanOrEqual(2),
      { timeout: 10_000, interval: 50 },
    );
    release();
    await held;
    const both = await started;
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    const ids = both.map((r) => (r.ok ? (r.data as { id: string }).id : ""));
    expect(ids[0]).toBe(ids[1]);
    const rows = await owner
      .select()
      .from(documents)
      .where(eq(documents.orgId, ORG));
    expect(rows).toHaveLength(before + 1);
    expect(rows.filter((d) => d.importIdempotencyKey === key)).toHaveLength(1);
  }, 30_000);
});
