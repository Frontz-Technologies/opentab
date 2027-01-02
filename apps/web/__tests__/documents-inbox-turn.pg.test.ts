/**
 * A person's save of an inbox file beside the reader's reading of it, on a real
 * PostgreSQL (B79). Both take the organisation's turn: a transaction holds it,
 * the two calls queue behind it in a stated order, then it lets go. Runs only
 * with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documentFlags,
  documentLinks,
  documents,
  files,
  inboxItems,
  organisations,
  users,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { asApp } from "./books/writer-fixtures";
import { backendPid } from "./helpers/pg-wait";
import { USER, ctxFor } from "./helpers/capability-fixtures";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { db as appDb } from "@/lib/db";
import {
  saveBillForInboxItem,
  setReadState,
  stageSourceFile,
} from "@/lib/inbox";
import { takeOrgTurn } from "@/lib/inbox/lock";
import { execute } from "@/lib/capabilities";
import { lockDocument } from "@/lib/books";
import { seedFile } from "./helpers/documents-fixtures";
import { testOrg } from "@opentab/db/test-utils";
import { orgScope } from "./helpers/org-scope";
import { completeSourceRecord } from "./helpers/ingest";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

async function stageUnread() {
  const slug = `inbox-turn-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  const out = await stageSourceFile(orgScope(db, org.id), org.id, {
    buffer: Buffer.from(`%PDF-1.7 ${slug}`),
    name: "bill.pdf",
    mimeType: "application/pdf",
    externalRef: slug,
    mailDate: "2026-03-09",
  });
  if (out.kind !== "staged") throw new Error("expected staged");
  await setReadState(db, org.id, out.inboxItemId, "incomplete");
  return { orgId: org.id, id: out.inboxItemId };
}

const read = (orgId: string, id: string) =>
  completeSourceRecord(orgId, id, {
    kind: "invoice",
    amount: "123",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "TURN 1",
    counterpartyName: "Supplier SA",
    counterpartyTaxId: "EL123456789",
  });

const save = (orgId: string, id: string) =>
  asApp(db, orgId, (tx) =>
    saveBillForInboxItem(tx as never, orgId, id, {
      attemptId: "a1",
      total: "99.00",
      document: {
        orgId,
        kind: "bill",
        origin: "mailbox",
        counterpartyName: "Typed supplier",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [
            { name: "Item", quantity: "1", unitPrice: "99.00", taxes: [] },
          ],
        },
      },
    }),
  );

/** Resolves once `count` backends wait behind the backend `holderPid`. */
const waiting = (holderPid: number, count: number) =>
  vi.waitFor(
    async () => {
      const result: unknown = await db.execute(
        sql`select count(*)::int as n from pg_stat_activity where ${holderPid} = any(pg_blocking_pids(pid))`,
      );
      const rows = Array.isArray(result)
        ? result
        : (result as { rows: unknown[] }).rows;
      expect((rows[0] as { n: number }).n).toBeGreaterThanOrEqual(count);
    },
    { timeout: 5_000, interval: 20 },
  );

/** Holds the turn, queues `first` then `second` behind it, and lets go. */
async function inOrder<A, B>(
  orgId: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let holderPid = 0;
  let held!: () => void;
  const ready = new Promise<void>((r) => (held = r));
  const holder = asApp(db, orgId, async (tx) => {
    holderPid = await backendPid(tx as unknown as TestDatabase);
    await takeOrgTurn(tx as never, orgId);
    held();
    await gate;
  });
  await ready;
  const a = first();
  await waiting(holderPid, 1);
  const b = second();
  await waiting(holderPid, 2);
  release();
  await holder;
  return Promise.all([a, b]);
}

const billsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));
const rowOf = async (id: string) =>
  (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

describe.skipIf(!enabled)("a save beside a reading of the same file", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    await db.delete(documentFlags).where(inArray(documentFlags.orgId, orgs));
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, orgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, orgs));
    await db.delete(files).where(inArray(files.orgId, orgs));
    await db.delete(documentLinks).where(inArray(documentLinks.orgId, orgs));
    await db.delete(documents).where(inArray(documents.orgId, orgs));
    await db.delete(contacts).where(inArray(contacts.orgId, orgs));
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("books the person's bill when it lands between the reading and its booking", async () => {
    const { orgId, id } = await stageUnread();

    const [, saved] = await inOrder(
      orgId,
      () => read(orgId, id),
      () => save(orgId, id),
    );

    const bills = await billsOf(orgId);
    expect(bills).toMatchObject([{ payableTotal: "99.00" }]);
    expect(saved).toEqual({ kind: "saved", id: bills[0].id });
  });

  it("keeps the person's bill when the save went first", async () => {
    const { orgId, id } = await stageUnread();

    const [saved] = await inOrder(
      orgId,
      () => save(orgId, id),
      () => read(orgId, id),
    );

    const bills = await billsOf(orgId);
    expect(bills).toMatchObject([{ payableTotal: "99.00" }]);
    expect(saved).toEqual({ kind: "saved", id: bills[0].id });
    expect(await rowOf(id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: bills[0].id,
      linkMethod: "entered",
    });
  });

  it("lets a supplier credit with a file wait its turn before it locks the bill", async () => {
    await db
      .insert(users)
      .values({
        id: USER,
        email: `credit-turn-${USER}@example.test`,
        name: "User",
      })
      .onConflictDoNothing();
    const { orgId } = await stageUnread();
    const run = (
      name: "create_bill" | "create_supplier_credit",
      input: unknown,
    ) => {
      const ctx = ctxFor(db as never);
      return execute(name, input, {
        ...ctx,
        principal: { ...ctx.principal, orgId },
      });
    };
    const content = (unitPrice: string) => ({
      counterpartyName: "Acme",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      lines: [{ name: "Item", quantity: "1", unitPrice, taxes: [] }],
    });
    const made = await run("create_bill", content("50.00"));
    if (!made.ok) throw new Error(made.error.message);
    const billId = (made.data as { id: string }).id;
    const [file] = await db
      .insert(files)
      .values({
        orgId,
        storageKey: `${orgId}/receipts/credit.pdf`,
        originalName: "credit.pdf",
        mimeType: "application/pdf",
        size: 10,
        storedAt: new Date(),
        sha256: "e".repeat(64),
      })
      .returning();

    // Another write on the bill: it has the turn and then takes the bill.
    let credit: ReturnType<typeof run> | undefined;
    await asApp(db, orgId, async (tx) => {
      const holderPid = await backendPid(tx as unknown as TestDatabase);
      await takeOrgTurn(tx as never, orgId);
      credit = run("create_supplier_credit", {
        ...content("10.00"),
        fileId: file.id,
        credits: [{ documentId: billId }],
      });
      await waiting(holderPid, 1);
      await lockDocument(tx as never, orgId, billId);
    });

    expect(await credit).toMatchObject({ ok: true });
  });

  it("books once when two tabs name the supplier at the same time", async () => {
    await db
      .insert(users)
      .values({ id: USER, email: "user@example.test", name: "User" })
      .onConflictDoNothing();
    const { orgId } = await stageUnread();
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId,
        direction: "purchase",
        kind: "bill",
        source: "mailbox",
        externalRef: `nameless-${randomUUID()}`,
        fileId: (
          await seedFile(db, orgId, {
            sha256: "c".repeat(64),
            originalName: "scan.pdf",
            storageKey: `${orgId}/sources/scan.pdf`,
          })
        ).id,
        amount: "80.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        buildFailure: "supplier_required",
      })
      .returning();
    const tab = () => {
      const ctx = ctxFor(db as never);
      return execute(
        "name_record_supplier",
        { inboxItemId: row.id, name: "Acme" },
        { ...ctx, principal: { ...ctx.principal, orgId } },
      );
    };

    const [first, second] = await inOrder(orgId, tab, tab);

    const bills = await billsOf(orgId);
    expect(bills).toMatchObject([{ payableTotal: "80.00" }]);
    expect(first).toMatchObject({ ok: true, data: { kind: "saved" } });
    expect(second).toMatchObject({
      ok: true,
      data: { kind: "booked", id: bills[0].id, own: true },
    });
    expect(
      await db.select().from(contacts).where(eq(contacts.orgId, orgId)),
    ).toHaveLength(1);
  });
});
