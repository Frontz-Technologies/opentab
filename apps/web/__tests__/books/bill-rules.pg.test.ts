/**
 * Races of the bill writers on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing. Each race is forced: a third connection holds a row until both
 * writers wait for it (counted behind that connection's own lock only), then lets go.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import { createDb, type Db } from "@opentab/db";
import {
  createBill,
  recordAutomaticPayment,
  updateBill,
  versionOf,
  voidBill,
  voidPayment,
} from "@/lib/books";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("lib/books bill writers race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();
  const contact = randomUUID();

  const asApp = <T>(fn: (tx: Db) => Promise<T>) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  const bill = (paidOn?: string) =>
    asApp((tx) =>
      createBill(tx, {
        document: {
          orgId: org,
          kind: "bill",
          origin: "manual",
          contactId: contact,
          issueDate: "2026-03-10",
          currencyCode: "EUR",
          content: {
            mode: "computed",
            lines: [
              {
                name: "Rent",
                quantity: "1",
                unitPrice: "50.00",
                taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
              },
            ],
          },
        },
        paidOn,
      }),
    );

  /**
   * Holds `row` (a `for update` select) on its own connection until `release()`;
   * resolves with that connection's backend pid once the lock is taken.
   */
  async function hold(table: "document" | "payment", id: string) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let taken!: (pid: number) => void;
    const locked = new Promise<number>((r) => (taken = r));
    const done = owner.transaction(async (tx) => {
      await tx.execute(
        sql`select id from ${sql.raw(table)} where id = ${id} for update`,
      );
      taken(await backendPid(tx));
      await gate;
    });
    return { pid: await locked, release, done };
  }

  async function bothWaiting(pid: number) {
    const deadline = Date.now() + 20_000;
    while ((await waitingBehind(owner, pid)) < 2) {
      if (Date.now() > deadline) throw new Error("the writers never waited");
      // eslint-disable-next-line no-restricted-syntax -- polling the server for waiting sessions, no event to wait for
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  const doc = async (id: string) =>
    (
      await owner.$client.unsafe(
        `select status, paid_total::text as paid, notes from document where id = '${id}'`,
      )
    )[0];

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    await owner.$client.unsafe(
      `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${org}', 'Race', 'x-${org}', 'EUR', 'CH', 'UTC')`,
    );
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'S')`,
    );
  });
  afterAll(async () => {
    for (const table of [
      "payment_allocation",
      "payment",
      "document_line_tax",
      "document_line",
      "document",
    ]) {
      await owner.$client.unsafe(
        `delete from ${table} where org_id = '${org}'`,
      );
    }
    await owner.$client.unsafe(`delete from contact where org_id = '${org}'`);
    await owner.$client.unsafe(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
  });

  it("two saves of one bill with one version: one wins, the loser gets changed_elsewhere and writes nothing", async () => {
    const { id } = await bill();
    const [row] = await owner
      .select({ updatedAt: documents.updatedAt })
      .from(documents)
      .where(eq(documents.id, id));
    const version = versionOf(row.updatedAt);
    const holder = await hold("document", id);
    const save = (notes: string) =>
      asApp((tx) =>
        updateBill(tx, {
          orgId: org,
          documentId: id,
          version,
          changes: { notes },
        }),
      );
    const saves = Promise.allSettled([save("first"), save("second")]);
    await bothWaiting(holder.pid);
    holder.release();
    await holder.done;
    const results = await saves;
    const won = results.findIndex((r) => r.status === "fulfilled");
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results[1 - won]).toMatchObject({
      status: "rejected",
      reason: { code: "changed_elsewhere" },
    });
    expect((await doc(id)).notes).toBe(won === 0 ? "first" : "second");
  });

  it("voidBill with its payment against voidPayment: no deadlock, one void of the payment, the bill void", async () => {
    const { id } = await bill("2026-03-12");
    const [{ pid }] = await owner.$client.unsafe(
      `select p.id as pid from payment p join payment_allocation a on a.payment_id = p.id where a.document_id = '${id}'`,
    );
    const holder = await hold("payment", pid as string);
    const calls = Promise.allSettled([
      asApp((tx) =>
        voidBill(tx, { orgId: org, documentId: id, withPayment: true }),
      ),
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId: pid as string })),
    ]);
    await bothWaiting(holder.pid);
    holder.release();
    await holder.done;
    const [voidedBill, voidedPayment] = await calls;
    expect(voidedBill.status).toBe("fulfilled");
    // Either order is right; the payment is void once, and a late voidPayment says so.
    if (voidedPayment.status === "rejected") {
      expect(voidedPayment.reason).toMatchObject({ code: "payment_voided" });
    }
    expect(await doc(id)).toMatchObject({ status: "void", paid: "0.00" });
    const [{ n }] = await owner.$client.unsafe(
      `select count(*)::int as n from payment where id = '${pid}' and voided_at is not null`,
    );
    expect(n).toBe(1);
  });

  it("an edit that moves the payment against voidPayment of the same payment: one consistent state", async () => {
    const { id } = await bill("2026-03-12");
    const [{ pid }] = await owner.$client.unsafe(
      `select p.id as pid from payment p join payment_allocation a on a.payment_id = p.id where a.document_id = '${id}'`,
    );
    const holder = await hold("payment", pid as string);
    const calls = Promise.allSettled([
      asApp((tx) =>
        updateBill(tx, { orgId: org, documentId: id, paidOn: "2026-03-14" }),
      ),
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId: pid as string })),
    ]);
    await bothWaiting(holder.pid);
    holder.release();
    await holder.done;
    await calls;
    const [{ open }] = await owner.$client.unsafe(
      `select count(*)::int as open from payment p join payment_allocation a on a.payment_id = p.id where a.document_id = '${id}' and p.voided_at is null`,
    );
    const state = await doc(id);
    // Paid exactly what the live payments add up to: never twice, never a half state.
    expect(state.paid).toBe(open === 0 ? "0.00" : "62.00");
    expect(open).toBeLessThanOrEqual(1);
  });

  it("a corrected total against the undo of the automatic payment: it follows, or it is gone", async () => {
    const { id } = await asApp((tx) =>
      createBill(tx, {
        document: {
          orgId: org,
          kind: "bill",
          origin: "integration",
          integration: "mydata",
          contactId: contact,
          issueDate: "2026-03-10",
          currencyCode: "EUR",
          content: {
            mode: "computed",
            lines: [
              { name: "Rent", quantity: "1", unitPrice: "124", taxes: [] },
            ],
          },
        },
        paid: {
          origin: "record",
          today: new Date().toISOString().slice(0, 10),
        },
      }),
    );
    const [{ pid }] = await owner.$client.unsafe(
      `select id as pid from payment where auto_document_id = '${id}'`,
    );
    const holder = await hold("payment", pid as string);
    const calls = Promise.allSettled([
      asApp((tx) =>
        updateBill(tx, {
          orgId: org,
          documentId: id,
          content: {
            mode: "computed",
            lines: [
              { name: "Rent", quantity: "1", unitPrice: "134", taxes: [] },
            ],
          },
        }),
      ),
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId: pid as string })),
    ]);
    await bothWaiting(holder.pid);
    holder.release();
    await holder.done;
    const [saved, undone] = await calls;
    expect([saved.status, undone.status]).toEqual(["fulfilled", "fulfilled"]);
    // Either order: the payment is void and pays nothing.
    expect(await doc(id)).toMatchObject({ paid: "0.00" });
    const rows = await owner.$client.unsafe(
      `select voided_at is null as live from payment where auto_document_id = '${id}'`,
    );
    expect(rows).toEqual([{ live: false }]);
  });

  it("two automatic calls on one bill at once: one payment", async () => {
    const { id } = await bill();
    const holder = await hold("document", id);
    const call = () =>
      asApp((tx) =>
        recordAutomaticPayment(tx, {
          orgId: org,
          documentId: id,
          paid: {
            origin: "record",
            today: new Date().toISOString().slice(0, 10),
          },
        }),
      );
    const calls = Promise.all([call(), call()]);
    await bothWaiting(holder.pid);
    holder.release();
    await holder.done;
    expect((await calls).filter(Boolean)).toHaveLength(1);
    expect(await doc(id)).toMatchObject({ paid: "62.00" });
  });
});
