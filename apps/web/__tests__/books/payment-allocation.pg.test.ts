/**
 * Races of recordPayment and voidPayment on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  applyTransition,
  recordPayment,
  updateDocument,
  voidPayment,
} from "@/lib/books";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("payments race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();
  const otherOrg = randomUUID();

  const asApp = <T>(fn: (tx: Db) => Promise<T>, orgId = org) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  async function insertDocument(
    kind: "invoice" | "bill",
    payable: string,
    orgId = org,
  ): Promise<string> {
    const contact = randomUUID();
    const id = randomUUID();
    const sale = kind === "invoice";
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${orgId}', 'C')`,
    );
    await owner.$client.unsafe(
      `insert into document (amounts_mode, id, org_id, kind, direction, origin, issuer, status, type_code, number, contact_id, issue_date,
         currency_code, exchange_rate, line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total, number_key)
       values ('computed', '${id}', '${orgId}', '${kind}', '${sale ? "sale" : "purchase"}', 'manual', '${sale ? "opentab" : "external"}',
         '${sale ? "issued" : "booked"}', '380', 'N-${id.slice(0, 8)}', '${contact}', '2026-02-10', 'EUR', 1,
         ${payable}, ${payable}, ${payable}, ${payable}, 'N-${id.slice(0, 8)}')`,
    );
    return id;
  }

  const pay = (
    documentIds: string[],
    amount: string,
    direction: "in" | "out" = "in",
    orgId = org,
  ) =>
    asApp(
      (tx) =>
        recordPayment(tx, {
          orgId,
          direction,
          paidOn: "2026-04-10",
          amount: String(Number(amount) * documentIds.length) + ".00",
          currencyCode: "EUR",
          allocations: documentIds.map((documentId) => ({
            documentId,
            amount,
          })),
        }),
      orgId,
    );

  /** paid_total equals the allocations of payments that are not void, and stays within payable. */
  async function expectConsistent(id: string) {
    const [row] = await owner.$client.unsafe(
      `select d.paid_total::text as paid, d.payable_total::text as payable, d.status,
         coalesce((select sum(a.amount) from payment_allocation a join payment p on p.id = a.payment_id
           where a.document_id = d.id and p.voided_at is null), 0)::text as allocated
       from document d where d.id = '${id}'`,
    );
    expect(Number(row.paid)).toBe(Number(row.allocated));
    expect(Number(row.paid)).toBeLessThanOrEqual(Number(row.payable));
    return row as unknown as { paid: string; payable: string; status: string };
  }

  const refusalCodes = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => (r.reason as { code?: string; name: string }).code);

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 10 });
    for (const id of [org, otherOrg]) {
      await owner.$client.unsafe(
        `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${id}', 'Race', 'x-${id}', 'EUR', 'CH', 'UTC')`,
      );
    }
  });
  afterAll(async () => {
    for (const id of [org, otherOrg]) {
      for (const table of [
        "payment_allocation",
        "payment",
        "document_line_tax",
        "document_line",
        "document",
        "contact",
      ]) {
        await owner.$client.unsafe(
          `delete from ${table} where org_id = '${id}'`,
        );
      }
      await owner.$client.unsafe(`delete from organisation where id = '${id}'`);
    }
    await owner.$client.end();
  });

  it("two payments for the whole balance at once: one is refused", async () => {
    const id = await insertDocument("invoice", "100.00");
    const results = await Promise.allSettled([
      pay([id], "100.00"),
      pay([id], "100.00"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(refusalCodes(results)).toEqual(["exceeds_open_balance"]);
    expect((await expectConsistent(id)).paid).toBe("100.00");
  });

  it("many small payments at once never pass the total", async () => {
    const id = await insertDocument("invoice", "100.00");
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => pay([id], "30.00")),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect((await expectConsistent(id)).paid).toBe("90.00");
  });

  it("a payment and a void of the invoice at once: never void with payments", async () => {
    const id = await insertDocument("invoice", "100.00");
    const results = await Promise.allSettled([
      pay([id], "100.00"),
      asApp((tx) =>
        applyTransition(tx, { orgId: org, documentId: id, action: "void" }),
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const row = await expectConsistent(id);
    expect(row.status === "void" && Number(row.paid) > 0).toBe(false);
  });

  it("a payment and an edit of a bill at once: totals stay consistent", async () => {
    const id = await insertDocument("bill", "100.00");
    await Promise.allSettled([
      pay([id], "100.00", "out"),
      asApp((tx) =>
        updateDocument(tx, {
          orgId: org,
          documentId: id,
          changes: {},
          content: {
            mode: "computed",
            lines: [
              {
                name: "L",
                quantity: "1",
                unitPrice: "10.00",
                taxes: [],
              },
            ],
          },
        }),
      ),
    ]);
    await expectConsistent(id);
  });

  it("payments over the same two documents in opposite order do not deadlock", async () => {
    const a = await insertDocument("invoice", "100.00");
    const b = await insertDocument("invoice", "100.00");
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        pay(i % 2 ? [a, b] : [b, a], "10.00"),
      ),
    );
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect((await expectConsistent(a)).paid).toBe("60.00");
    expect((await expectConsistent(b)).paid).toBe("60.00");
  });

  it("a void and a new payment over the same documents at once", async () => {
    const a = await insertDocument("invoice", "100.00");
    const b = await insertDocument("invoice", "100.00");
    const { paymentId } = await pay([a, b], "100.00");
    const results = await Promise.allSettled([
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId })),
      pay([b, a], "100.00"),
    ]);
    // Either order is fine; the second payment fits only after the void.
    expect(results[0].status).toBe("fulfilled");
    await expectConsistent(a);
    await expectConsistent(b);
  });

  it("two voids of one payment at once: one wins", async () => {
    const id = await insertDocument("invoice", "100.00");
    const { paymentId } = await pay([id], "40.00");
    const results = await Promise.allSettled([
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId })),
      asApp((tx) => voidPayment(tx, { orgId: org, paymentId })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(refusalCodes(results)).toEqual(["payment_voided"]);
    expect((await expectConsistent(id)).paid).toBe("0.00");
  });

  it("another organisation cannot pay or void this one's documents", async () => {
    const id = await insertDocument("invoice", "100.00");
    const { paymentId } = await pay([id], "10.00");
    const [paid, voided] = await Promise.allSettled([
      pay([id], "10.00", "in", otherOrg),
      asApp((tx) => voidPayment(tx, { orgId: otherOrg, paymentId }), otherOrg),
    ]);
    expect(paid.status).toBe("rejected");
    expect(voided.status).toBe("rejected");
    expect((await expectConsistent(id)).paid).toBe("10.00");
  });
});
