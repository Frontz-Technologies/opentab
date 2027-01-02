/**
 * Races of the lib/books writers on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { allocateNumber } from "@/lib/books/numbering";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { createDb, type Db } from "@opentab/db";
import {
  createDocumentLinks,
  createDocumentOnce,
  applyTransition,
  assertPeriodOpen,
  closePeriod,
  lockDocument,
  recordPayment,
  reopenPeriod,
  updateBill,
  updateDocument,
  voidPayment,
} from "@/lib/books";
import { registry } from "@/lib/capabilities/registry";
import { actFacts } from "@/lib/capabilities/areas/documents/facts";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("lib/books writers race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();

  /** One transaction as opentab_app inside the organisation. */
  const asApp = <T>(fn: (tx: Db) => Promise<T>) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  async function draftInvoice(): Promise<string> {
    const contact = randomUUID();
    const id = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'C')`,
    );
    await owner.$client.unsafe(
      `insert into document (id, org_id, kind, direction, origin, issuer, status, type_code, contact_id, issue_date, currency_code, exchange_rate, amounts_mode)
       values ('${id}', '${org}', 'invoice', 'sale', 'manual', 'opentab', 'draft', '380', '${contact}', '2026-02-10', 'EUR', 1, 'computed')`,
    );
    await owner.$client.unsafe(
      `insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount)
       values ('${org}', '${id}', 1, 'Seed', 1, 10, 10.00)`,
    );
    return id;
  }

  const close = (startsOn: string, endsOn: string) =>
    asApp((tx) =>
      closePeriod(tx, {
        orgId: org,
        userId: null,
        startsOn,
        endsOn,
        now: new Date(),
      }),
    );

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    await owner.$client.unsafe(
      `insert into organisation (id, name, slug, country_code, default_currency, time_zone) values ('${org}', 'Race', 'x-${org}', 'CH', 'EUR', 'UTC')`,
    );
  });
  afterAll(async () => {
    for (const table of [
      "payment_allocation",
      "payment",
      "document_link",
      "document_line_tax",
      "document_line",
      "document",
    ]) {
      await owner.$client.unsafe(
        `delete from ${table} where org_id = '${org}'`,
      );
    }
    await owner.$client.unsafe(
      `delete from document_series where org_id = '${org}'`,
    );
    await owner.$client.unsafe(`delete from contact where org_id = '${org}'`);
    await owner.$client.unsafe(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
  });

  it("two numbers at once are different and have no gap", async () => {
    const numbers = await Promise.all(
      Array.from({ length: 10 }, () =>
        asApp((tx) => allocateNumber(tx, org, "invoice")),
      ),
    );
    const set = new Set(numbers.map((n) => n.number));
    expect(set.size).toBe(10);
    expect([...set].sort()[9]).toBe("INV-0010");
  });

  it("two edits at once leave the lines of one of them and matching totals", async () => {
    const id = await draftInvoice();
    const edit = (name: string, count: number) =>
      asApp((tx) =>
        updateDocument(tx, {
          orgId: org,
          documentId: id,
          changes: {},
          content: {
            mode: "computed",
            lines: Array.from({ length: count }, () => ({
              name,
              quantity: "1",
              unitPrice: "10.00",
              taxes: [
                { taxType: "vat" as const, categoryCode: "S", rate: "24" },
              ],
            })),
          },
        }),
      );
    await Promise.all([edit("A", 3), edit("B", 5)]);
    const rows = await owner.$client.unsafe(
      `select name, count(*)::int as n from document_line where document_id = '${id}' group by name`,
    );
    expect(rows).toHaveLength(1);
    const [doc] = await owner.$client.unsafe(
      `select line_net_total::text as net from document where id = '${id}'`,
    );
    expect(doc.net).toBe(`${rows[0].n * 10}.00`);
  });

  it("two issues of the same draft: one wins, one number is used", async () => {
    const id = await draftInvoice();
    const issue = () =>
      asApp((tx) =>
        applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
      );
    const results = await Promise.allSettled([issue(), issue()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { name: "InvalidTransitionError" },
    });
  });

  it("an edit and an issue at once: lines and totals match, or the edit is refused", async () => {
    const id = await draftInvoice();
    const edit = asApp((tx) =>
      updateDocument(tx, {
        orgId: org,
        documentId: id,
        changes: {},
        content: {
          mode: "computed",
          lines: [
            {
              name: "L",
              quantity: "2",
              unitPrice: "10.00",
              taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
            },
          ],
        },
      }),
    );
    const issue = asApp((tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    const [e, i] = await Promise.allSettled([edit, issue]);
    expect(i.status).toBe("fulfilled");
    const [doc] = await owner.$client.unsafe(
      `select status, line_net_total::text as net, (select count(*)::int from document_line where document_id = '${id}') as n from document where id = '${id}'`,
    );
    expect(doc.status).toBe("issued");
    // Either the edit ran first (one line, 20.00) or the issue did and the edit was refused (the seed line stays).
    if (e.status === "fulfilled")
      expect([doc.n, doc.net]).toEqual([1, "20.00"]);
    else expect([doc.n, doc.net]).toEqual([1, "0.00"]);
  });

  // A credit note and its invoice belong to one client.
  let client: string | undefined;
  async function sale(kind: "invoice" | "credit_note", total: string) {
    const id = randomUUID();
    if (!client) {
      client = randomUUID();
      await owner.$client.unsafe(
        `insert into contact (id, org_id, display_name) values ('${client}', '${org}', 'C')`,
      );
    }
    const contact = client;
    await owner.$client.unsafe(
      `insert into document (amounts_mode, id, org_id, kind, direction, origin, issuer, status, type_code, number, contact_id, reason, issue_date, currency_code, exchange_rate, line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total, number_key)
       values ('computed', '${id}', '${org}', '${kind}', 'sale', 'manual', 'opentab', 'issued', '${kind === "invoice" ? "380" : "381"}', 'R-${id.slice(0, 8)}', '${contact}', ${kind === "invoice" ? "null" : "'return'"}, '2026-02-10', 'EUR', 1, ${total}, ${total}, ${total}, ${total}, 'R-${id.slice(0, 8)}')`,
    );
    return id;
  }

  it("two credit notes over the same two invoices in opposite order do not deadlock or over-credit", async () => {
    const i1 = await sale("invoice", "100");
    const i2 = await sale("invoice", "100");
    const c1 = await sale("credit_note", "200");
    const c2 = await sale("credit_note", "200");
    // Several links in ONE transaction each, listed in opposite order.
    const linkAll = (from: string, targets: string[]) =>
      asApp((tx) =>
        createDocumentLinks(tx, {
          orgId: org,
          fromDocumentId: from,
          links: targets.map((toDocumentId) => ({
            toDocumentId,
            type: "credits" as const,
            amount: "100.00",
          })),
        }),
      );
    const results = await Promise.allSettled([
      linkAll(c1, [i1, i2]),
      linkAll(c2, [i2, i1]),
    ]);
    expect(
      results.some(
        (r) => r.status === "rejected" && String(r.reason).includes("deadlock"),
      ),
    ).toBe(false);
    const rows = await owner.$client.unsafe(
      `select to_document_id, sum(amount)::text as s from document_link where to_document_id in ('${i1}', '${i2}') group by 1`,
    );
    expect(rows.map((r) => r.s).sort()).toEqual(["100.00", "100.00"]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("closing a period waits for a write in flight and refuses the next one", async () => {
    // Only a record (booked) document is guarded by the period; drafts are free.
    const id = await draftInvoice();
    await owner.$client.unsafe(
      `update document set kind = 'bill', direction = 'purchase', issuer = 'external', status = 'booked', number = 'N-${id.slice(0, 8)}', number_key = 'N-${id.slice(0, 8)}', line_net_total = 10, tax_exclusive_total = 10, tax_inclusive_total = 10, payable_total = 10 where id = '${id}'`,
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let saved!: () => void;
    const oneLine = {
      mode: "computed" as const,
      lines: [{ name: "Seed", quantity: "1", unitPrice: "10.00", taxes: [] }],
    };
    const written = new Promise<void>((r) => (saved = r));
    const writer = asApp(async (tx) => {
      await updateBill(tx, {
        orgId: org,
        documentId: id,
        content: oneLine,
      });
      saved();
      await gate;
    });
    await written;
    let closed = false;
    const closer = close("2026-01-01", "2026-12-31").then(() => {
      closed = true;
    });
    // eslint-disable-next-line no-restricted-syntax -- proves the closer did not run while the write was open
    await new Promise((r) => setTimeout(r, 500));
    expect(closed).toBe(false);
    release();
    await writer;
    await closer;
    await expect(
      asApp((tx) =>
        updateBill(tx, {
          orgId: org,
          documentId: id,
          content: oneLine,
        }),
      ),
    ).rejects.toMatchObject({ name: "PeriodClosedError" });
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
  });
  /** A booked bill of 10.00 that names its supplier, linked to no contact unless given. */
  async function bill(contactId: string | null = null): Promise<string> {
    const id = await draftInvoice();
    await owner.$client.unsafe(
      `update document set kind = 'bill', direction = 'purchase', issuer = 'external', status = 'booked', amounts_mode = 'recorded', number = 'B-${id.slice(0, 8)}', number_key = 'B-${id.slice(0, 8)}', contact_id = ${contactId ? `'${contactId}'` : "null"}, counterparty_name = 'Supplier', line_net_total = 10, tax_exclusive_total = 10, tax_inclusive_total = 10, payable_total = 10 where id = '${id}'`,
    );
    return id;
  }

  const pay = (tx: Db, documentId: string, contactId?: string) =>
    recordPayment(tx, {
      orgId: org,
      direction: "out",
      paidOn: "2026-02-10",
      amount: "10.00",
      currencyCode: "EUR",
      contactId,
      allocations: [{ documentId, amount: "10.00" }],
    });

  /** A capability's handler in the transaction of `tx`. */
  const run = (tx: Db, name: string, input: unknown) =>
    registry.get(name)!.handler!(
      {
        db: tx,
        principal: { orgId: org, userId: null },
        org: { countryCode: "CH" },
        channel: "web",
        now: () => new Date(),
      } as never,
      input as never,
      undefined as never,
    );

  // A writer holds the period lock, a close queues behind it, `actor` behind the close.
  // True when `row` stayed free: an actor holding it would close a circle.
  async function freeWhileQueued(
    actor: (tx: Db) => Promise<unknown>,
    row: SQL,
    later: (tx: Db) => Promise<unknown>,
  ): Promise<boolean> {
    let holder = 0;
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const writer = asApp(async (tx) => {
      await assertPeriodOpen(tx, org, ["2027-06-01"]);
      holder = await backendPid(tx as unknown as typeof owner);
      await released;
      await later(tx);
    });
    const waiting = (n: number) =>
      vi.waitFor(
        async () => expect(await waitingBehind(owner, holder)).toBe(n),
        { timeout: 10_000, interval: 50 },
      );
    const running: Promise<unknown>[] = [writer];
    let free = false;
    try {
      await vi.waitFor(() => expect(holder).toBeGreaterThan(0));
      running.push(close("2019-01-01", "2019-01-31"));
      await waiting(1);
      running.push(asApp(actor));
      await waiting(2);
      free = await asApp((tx) =>
        tx.execute(sql`${row} for update nowait`),
      ).then(
        () => true,
        () => false,
      );
    } finally {
      release();
    }
    await Promise.all(running);
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
    return free;
  }

  /** `first` locks, `other` then waits on it, and only then does `first` go on. */
  async function crossing(
    first: (tx: Db) => Promise<unknown>,
    then: (tx: Db) => Promise<unknown>,
    other: (tx: Db) => Promise<unknown>,
  ) {
    let holds!: (pid: number) => void;
    const held = new Promise<number>((r) => (holds = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const a = asApp(async (tx) => {
      await first(tx);
      holds(await backendPid(tx as unknown as typeof owner));
      await released;
      await then(tx);
    });
    const pid = await held;
    const b = asApp(other);
    try {
      await vi.waitFor(
        async () => expect(await waitingBehind(owner, pid)).toBe(1),
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      release();
    }
    return (await Promise.allSettled([a, b])).map((r) => r.status);
  }

  it("an approved void holds no document while its facts wait behind a closing period", async () => {
    const id = await draftInvoice();
    // What an approved action runs: its facts, then the handler's period check.
    const approved = async (tx: Db) => {
      const ctx = { db: tx, principal: { orgId: org } } as Parameters<
        ReturnType<typeof actFacts>
      >[0];
      await actFacts("invoice", "void")(ctx, { id });
      await assertPeriodOpen(tx, org, ["2027-06-01"]);
    };
    expect(
      await freeWhileQueued(
        approved,
        sql`select id from document where id = ${id}`,
        (tx) => lockDocument(tx, org, id),
      ),
    ).toBe(true);
  });

  it("a payment void holds no payment while it waits behind a closing period", async () => {
    const id = await bill();
    const { paymentId } = await asApp((tx) => pay(tx, id));
    expect(
      await freeWhileQueued(
        (tx) => voidPayment(tx, { orgId: org, paymentId }),
        sql`select id from payment where id = ${paymentId}`,
        (tx) => lockDocument(tx, org, id),
      ),
    ).toBe(true);
  });

  it("keeping a bill's supplier while its payment is voided: both end", async () => {
    const id = await bill();
    const { paymentId } = await asApp((tx) => pay(tx, id));
    const done = await crossing(
      // The first step of the void, then the whole of it.
      (tx) =>
        tx.execute(
          sql`select id from payment where id = ${paymentId} for update`,
        ),
      (tx) => voidPayment(tx, { orgId: org, paymentId }),
      (tx) => run(tx, "keep_expense_supplier", { documentId: id }),
    );
    expect(done).toEqual(["fulfilled", "fulfilled"]);
  });

  it("a contact's new country while a payment names the contact: both end", async () => {
    const contact = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name, company) values ('${contact}', '${org}', 'K', 'K')`,
    );
    const id = await bill(contact);
    const done = await crossing(
      (tx) => lockDocument(tx, org, id),
      (tx) => pay(tx, id, contact),
      (tx) => run(tx, "update_contact", { id: contact, countryCode: "FR" }),
    );
    expect(done).toEqual(["fulfilled", "fulfilled"]);
  });

  it("deleting a payer while its payment is re-dated: both end", async () => {
    const contact = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'P')`,
    );
    const id = await bill();
    const { paymentId } = await asApp((tx) => pay(tx, id, contact));
    const done = await crossing(
      // The first step of the edit, then the whole of it.
      (tx) =>
        tx.execute(
          sql`select id from payment where id = ${paymentId} for update`,
        ),
      (tx) =>
        updateBill(tx, { orgId: org, documentId: id, paidOn: "2026-02-11" }),
      (tx) => run(tx, "delete_contact", { id: contact }),
    );
    expect(done).toEqual(["fulfilled", "fulfilled"]);
  });

  it("two overlapping closes at once: one succeeds, the other is refused", async () => {
    const results = await Promise.allSettled([
      close("2025-01-01", "2025-01-31"),
      close("2025-01-15", "2025-02-15"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { name: "PeriodOverlapError" },
    });
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
  });

  it("two reopens of one period at once: one reopens, the other finds it open", async () => {
    const { id } = await close("2024-01-01", "2024-01-31");
    const reopen = () =>
      asApp((tx) =>
        reopenPeriod(tx, { orgId: org, userId: null, id, now: new Date() }),
      );
    const results = await Promise.all([reopen(), reopen()]);
    expect(results.filter((r) => r === "not_closed")).toHaveLength(1);
    expect(results.filter((r) => typeof r === "object")).toHaveLength(1);
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
  });

  it("a void, a payment and a close of one document at once: no deadlock", async () => {
    const id = await draftInvoice();
    await owner.$client.unsafe(
      `update document set kind = 'bill', direction = 'purchase', issuer = 'external', status = 'booked', number = 'V-${id.slice(0, 8)}', number_key = 'V-${id.slice(0, 8)}', line_net_total = 10, tax_exclusive_total = 10, tax_inclusive_total = 10, payable_total = 10 where id = '${id}'`,
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let holds!: (pid: number) => void;
    const held = new Promise<number>((r) => (holds = r));
    // The void has its document and has not reached its period check yet.
    const voider = asApp(async (tx) => {
      await lockDocument(tx, org, id);
      holds(await backendPid(tx as never));
      await gate;
      await applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "void",
        voidReason: "mistake",
      });
    });
    const pid = await held;
    const payer = asApp((tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-02-10",
        amount: "10.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "10.00" }],
      }),
    );
    const paid = payer.then(
      () => "paid",
      () => "refused",
    );
    await vi.waitFor(async () =>
      expect(await waitingBehind(owner, pid)).toBe(1),
    );
    const closer = close("2026-01-01", "2026-12-31");
    await vi.waitFor(async () =>
      expect(await waitingBehind(owner, pid)).toBe(2),
    );
    release();
    await voider;
    await closer;
    expect(await paid).toBe("refused");
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
  });

  it("issuing a draft while the period closes: issued before the close, or refused", async () => {
    const id = await draftInvoice();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let done!: () => void;
    const issuedInTx = new Promise<void>((r) => (done = r));
    const issuer = asApp(async (tx) => {
      await applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "issue",
      });
      done();
      await gate;
    });
    await issuedInTx;
    let closed = false;
    const closer = close("2026-01-01", "2026-12-31").then(() => {
      closed = true;
    });
    // eslint-disable-next-line no-restricted-syntax -- proves the closer did not run while the issue was open
    await new Promise((r) => setTimeout(r, 500));
    expect(closed).toBe(false);
    release();
    await issuer;
    await closer;
    const [first] = await owner.$client.unsafe(
      `select status from document where id = '${id}'`,
    );
    expect(first.status).toBe("issued");
    // Once the period is closed, the next issue is refused and nothing is issued into it.
    const late = await draftInvoice();
    await expect(
      asApp((tx) =>
        applyTransition(tx, { orgId: org, documentId: late, action: "issue" }),
      ),
    ).rejects.toMatchObject({ name: "PeriodClosedError" });
    const [second] = await owner.$client.unsafe(
      `select status from document where id = '${late}'`,
    );
    expect(second.status).toBe("draft");
    await owner.$client.unsafe(
      `delete from fiscal_period where org_id = '${org}'`,
    );
  });

  it("the same key and the same number at once: the loser gets the winner's document, created: false", async () => {
    const key = `form:${randomUUID()}`;
    const contact = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'K')`,
    );
    const input = {
      orgId: org,
      kind: "invoice" as const,
      origin: "manual" as const,
      contactId: contact,
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      number: `RACE-${key.slice(-6)}`,
      importIdempotencyKey: key,
      content: {
        mode: "computed" as const,
        lines: [{ name: "A", quantity: "1", unitPrice: "10.00", taxes: [] }],
      },
    };
    // A third connection holds the winner's row, uncommitted, with this key and number.
    const winner = randomUUID();
    let commit!: () => void;
    const held = new Promise<void>((r) => (commit = r));
    let inserted!: () => void;
    const rowIn = new Promise<void>((r) => (inserted = r));
    let thirdPid!: number;
    const third = owner.transaction(async (tx) => {
      await tx.execute(
        sql`insert into document (id, org_id, kind, direction, origin, issuer, status, type_code, contact_id, issue_date, currency_code, exchange_rate, amounts_mode, number, import_idempotency_key, number_key)
            values (${winner}, ${org}, 'invoice', 'sale', 'manual', 'opentab', 'draft', '380', ${contact}, '2026-02-10', 'EUR', 1, 'computed', ${input.number}, ${key}, ${input.number})`,
      );
      thirdPid = await backendPid(tx);
      inserted();
      await held;
    });
    await rowIn;
    const loser = asApp((tx) => createDocumentOnce(tx, input));
    // The loser's insert must be waiting on the winner's row before the winner commits.
    await vi.waitFor(
      async () =>
        expect(await waitingBehind(owner, thirdPid)).toBeGreaterThan(0),
      { timeout: 10_000, interval: 50 },
    );
    commit();
    await third;
    const result = await loser;
    expect(result).toMatchObject({ created: false, id: winner });
    const rows = await owner.$client.unsafe(
      `select id from document where org_id = '${org}' and import_idempotency_key = '${key}'`,
    );
    expect(rows).toHaveLength(1);
  });
});
