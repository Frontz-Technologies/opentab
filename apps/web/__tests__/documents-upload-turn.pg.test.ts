/**
 * Mailbox and sync ingests beside other writers of their organisation, on a
 * real PostgreSQL: the bytes are stored before the organisation's turn. Runs
 * only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  documentFlags,
  documents,
  files,
  inboxItems,
  organisations,
  contacts,
  documentAttachments,
  auditEvents,
} from "@opentab/db/schema";
import { testOrg, type TestDatabase } from "@opentab/db/test-utils";
import { asApp } from "./books/writer-fixtures";

const enabled = process.env.TENANCY_PG === "1";
const store = vi.hoisted(() => ({
  /** Every upload waits for it. */
  gate: Promise.resolve() as Promise<unknown>,
  puts: 0,
}));

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    async () => {
      store.puts += 1;
      await store.gate;
    },
  ),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { db as appDb } from "@/lib/db";
import { sweepOrgFiles } from "@/lib/files";
import { stageSourceFile } from "@/lib/inbox";
import { ingestSourceRecord } from "./helpers/ingest";
import { storeDamagedRecord } from "@/lib/inbox/damaged";
import { takeOrgTurn } from "@/lib/inbox/lock";
import { orgScope } from "./helpers/org-scope";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

async function newOrg() {
  const slug = `upload-turn-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}

const pdf = (text: string) => Buffer.from(`%PDF-1.7 ${text}`);
const stage = (orgId: string, ref: string) =>
  stageSourceFile(orgScope(db, orgId), orgId, {
    buffer: pdf(ref),
    name: "bill.pdf",
    mimeType: "application/pdf",
    externalRef: ref,
    mailDate: "2026-03-09",
  });
const ingest = (orgId: string, ref: string, bytes = ref) =>
  ingestSourceRecord(orgId, {
    source: "mydata_received",
    externalRef: ref,
    direction: "purchase",
    kind: "invoice",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    counterpartyName: "Supplier SA",
    file: {
      buffer: pdf(bytes),
      name: "bill.pdf",
      mimeType: "application/pdf",
    },
  });

/** Holds every upload until the returned function is called. */
function holdUploads() {
  const gate = Promise.withResolvers<void>();
  store.gate = gate.promise;
  store.puts = 0;
  return gate.resolve;
}
const uploading = (n: number) =>
  vi.waitFor(() => expect(store.puts).toBe(n), { timeout: 5_000 });

const itemsOf = (orgId: string) =>
  db.select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const filesOf = (orgId: string) =>
  db.select().from(files).where(eq(files.orgId, orgId));

describe.skipIf(!enabled)("an ingest and its upload", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    for (const table of [
      auditEvents,
      documentFlags,
      documentAttachments,
      inboxItems,
      files,
      documents,
      contacts,
    ]) {
      await db.delete(table).where(inArray(table.orgId, orgs));
    }
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it.each([
    ["a mailed file", stage],
    ["a synced record", ingest],
  ] as const)(
    "leaves the turn free while %s uploads slowly",
    async (_name, run) => {
      const orgId = await newOrg();
      const release = holdUploads();
      const running = run(orgId, "slow");
      await uploading(1);

      // What a screen write does first; it gives up after 10 s.
      await asApp(db, orgId, (tx) => takeOrgTurn(tx as never, orgId));
      expect(await itemsOf(orgId)).toHaveLength(0);

      release();
      await running;
      expect(await itemsOf(orgId)).toHaveLength(1);
    },
  );

  it("stores the file of a damaged record read again, outside the turn", async () => {
    const orgId = await newOrg();
    await storeDamagedRecord(orgId, {
      source: "mydata_received",
      externalRef: "damaged",
      direction: "purchase",
    });
    const release = holdUploads();
    const running = ingest(orgId, "damaged");
    await uploading(1);

    await asApp(db, orgId, (tx) => takeOrgTurn(tx as never, orgId));
    release();
    await running;

    const [file] = await filesOf(orgId);
    expect(await itemsOf(orgId)).toMatchObject([
      { fileId: file.id, reviewReason: null },
    ]);
  });

  it.each([
    ["a mailed file", stage, "staged"],
    ["a synced record", ingest, "created"],
  ] as const)(
    "gives %s taken twice at once one record",
    async (_name, run, made) => {
      const orgId = await newOrg();
      const release = holdUploads();
      const running = Promise.all([run(orgId, "twice"), run(orgId, "twice")]);
      await uploading(2);
      release();

      const kinds = (await running).map((o) => o.kind);
      expect(kinds.sort()).toEqual(["duplicate", made].sort());
      expect(await itemsOf(orgId)).toHaveLength(1);
      expect(await filesOf(orgId)).toHaveLength(1);
    },
  );

  it("leaves the loser's file to the sweep", async () => {
    const orgId = await newOrg();
    const release = holdUploads();
    const running = Promise.all([
      ingest(orgId, "one record", "first bytes"),
      ingest(orgId, "one record", "other bytes"),
    ]);
    await uploading(2);
    release();
    await running;
    const [item] = await itemsOf(orgId);
    expect(await filesOf(orgId)).toHaveLength(2);

    const later = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
    await sweepOrgFiles((fn) => asApp(db, orgId, fn), orgId, { now: later });

    expect(await filesOf(orgId)).toMatchObject([{ id: item.fileId }]);
  });
});
