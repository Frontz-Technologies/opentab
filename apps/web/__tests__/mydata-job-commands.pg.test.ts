/**
 * Two workers run one sync command on a real PostgreSQL: the organisation's
 * turn lets one write. Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  auditEvents,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentLinks,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
  organisations,
} from "@opentab/db/schema";
import { testOrg, type TestDatabase } from "@opentab/db/test-utils";
import { db as appDb } from "@/lib/db";
import { contextForJob, execute } from "@/lib/capabilities";
import { toSourceRecord } from "@/lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { ingestSourceRecord } from "@/lib/inbox";
import { QUEUE } from "@/lib/jobs";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];
const mark = () => `4${String(Math.floor(Math.random() * 1e14))}`;

async function seed() {
  const slug = `job-race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(
      testOrg({ name: slug, slug, countryCode: "GR", taxId: "123456789" }),
    )
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}

const submission = (
  orgId: string,
  documentId: string,
  externalId: string,
  status: number,
) =>
  db.insert(countryIntegrationSubmissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    documentId,
    externalId,
    status,
    attemptCount: 1,
  });

async function store(orgId: string, record: ReturnType<typeof invoice>) {
  const { inboxItemId } = await ingestSourceRecord(
    orgId,
    toSourceRecord(record, "transmitted"),
    { manualOnly: true },
    { book: async () => null, correct: async () => null },
  );
  return inboxItemId;
}

/** Runs the command twice at once; returns the two kinds. */
async function race(
  orgId: string,
  name: Parameters<typeof execute>[0],
  input: object,
) {
  const run = async () =>
    execute(name, input, await contextForJob(orgId, QUEUE.INTEGRATION_SYNC));
  const results = await Promise.all([run(), run()]);
  return results.map((r) => (r.ok ? (r.data as { kind: string }).kind : r));
}

const auditRows = (orgId: string) =>
  db.select().from(auditEvents).where(eq(auditEvents.orgId, orgId));

describe.skipIf(!enabled)("sync commands on several connections", () => {
  afterAll(async () => {
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("two workers confirm one record: one write, one audit row", async () => {
    const orgId = await seed();
    const documentId = await seedSaleDocument(db, orgId);
    const externalId = mark();
    await submission(orgId, documentId, externalId, STATUS.STATED);
    const inboxItemId = await store(
      orgId,
      invoice(externalId, {
        date: "2026-03-10",
        series: "A",
        aa: "0040",
        counterpartVat: "987654321",
      }),
    );

    const kinds = await race(orgId, "confirm_sent_document", {
      inboxItemId,
      documentId,
    });

    expect(kinds.sort()).toEqual(["confirmed", "unchanged"]);
    expect(await auditRows(orgId)).toHaveLength(1);
  }, 60_000);

  it("two workers link one credit: one link, one audit row", async () => {
    const orgId = await seed();
    const parent = await seedSaleDocument(db, orgId);
    const [{ contactId }] = await db
      .select({ contactId: documents.contactId })
      .from(documents)
      .where(eq(documents.id, parent));
    const credit = await seedSaleDocument(db, orgId, {
      kind: "credit_note",
      number: "CN 1",
      contactId,
      // Our own credit note gets no second link.
      issuer: "external",
    });
    const [of, own] = [mark(), mark()];
    await submission(orgId, parent, of, STATUS.CONFIRMED);
    const inboxItemId = await store(
      orgId,
      invoice(own, { type: "5.1", correlated: [of] }),
    );
    await db
      .update(inboxItems)
      .set({ documentId: credit, status: INBOX_ITEM_STATUS.MATCHED })
      .where(eq(inboxItems.id, inboxItemId));

    const kinds = await race(orgId, "link_source_credit", { inboxItemId });

    expect(kinds.sort()).toEqual(["linked", "unchanged"]);
    expect(
      await db
        .select()
        .from(documentLinks)
        .where(eq(documentLinks.orgId, orgId)),
    ).toHaveLength(1);
    expect(await auditRows(orgId)).toHaveLength(1);
  }, 60_000);
});
