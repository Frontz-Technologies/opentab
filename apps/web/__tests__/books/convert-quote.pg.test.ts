/**
 * Two conversions of one quote on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  applyTransition,
  contentOf,
  convertQuote,
  createDocument,
} from "@/lib/books";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("quote conversion (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();
  const contact = randomUUID();
  let quote!: string;

  const asApp = <T>(fn: (tx: Db) => Promise<T>) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    const q = owner.$client.unsafe.bind(owner.$client);
    await q(
      `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${org}', 'Race', 'x-${org}', 'EUR', 'CH', 'UTC')`,
    );
    await q(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'C')`,
    );
    quote = await asApp((tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "quote",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-12-01",
        validUntil: "2026-12-31",
        currencyCode: "EUR",
        content: contentOf("computed", [
          {
            name: "Work",
            quantity: "1",
            unitPrice: "10.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ]),
      }).then((made) => made.id),
    );
    await asApp(async (tx) => {
      await applyTransition(tx, {
        orgId: org,
        documentId: quote,
        action: "send",
      });
      await applyTransition(tx, {
        orgId: org,
        documentId: quote,
        action: "accept",
      });
    });
  });
  afterAll(async () => {
    const q = owner.$client.unsafe.bind(owner.$client);
    for (const t of [
      "document_link",
      "document_line_tax",
      "document_line",
      "document",
    ]) {
      await q(`delete from ${t} where org_id = '${org}'`);
    }
    await q(`delete from document_series where org_id = '${org}'`);
    await q(`delete from contact where org_id = '${org}'`);
    await q(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
  });

  it("two clicks at once make one invoice and both get it", async () => {
    // A third connection holds the quote, so both conversions wait for it.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    let thirdPid!: number;
    const third = owner.transaction(async (tx) => {
      await tx.execute(
        sql`select id from document where id = ${quote} for update`,
      );
      thirdPid = await backendPid(tx);
      locked();
      await held;
    });
    await lockTaken;
    const click = () =>
      asApp((tx) =>
        convertQuote(tx, {
          orgId: org,
          documentId: quote,
          issueDate: "2026-12-20",
        }),
      );
    const both = Promise.all([click(), click()]);
    await vi.waitFor(
      async () => expect(await waitingBehind(owner, thirdPid)).toBe(2),
      { timeout: 10_000, interval: 50 },
    );
    release();
    await third;
    const [a, b] = await both;
    expect(a.invoiceId).toBe(b.invoiceId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    const docs = await owner.$client.unsafe(
      `select kind from document where org_id = '${org}'`,
    );
    expect(docs).toHaveLength(2);
    const links = await owner.$client.unsafe(
      `select type from document_link where org_id = '${org}'`,
    );
    expect(links).toHaveLength(1);
  });
});
