/**
 * Two cancels of one invoice at once, on real PostgreSQL (PGlite has one
 * connection, so it cannot overlap them). Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the
 * file when TENANCY_PG is missing. The integration is a stub: no tax authority
 * is contacted.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { inOrg } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { cancelDocument } from "@/lib/country/cancel-document";

describe.skipIf(!enabled)("one cancel at a time per invoice", () => {
  let owner: ReturnType<typeof createDb>;
  let holder: ReturnType<typeof createDb>;
  const orgs = [randomUUID(), randomUUID()];
  const cancel = vi.fn();

  /** One transaction as `opentab_app` inside the organisation, like a request. */
  const asOrg = ((
    identity: { orgId: string },
    fn: (tx: Db) => Promise<unknown>,
  ) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${identity.orgId}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    })) as unknown as typeof inOrg;

  const cancelAs = (orgId: string, documentId: string) =>
    cancelDocument({ orgId, documentId, userId: null }, { inOrg: asOrg });

  async function voidInvoice(orgId: string) {
    const [contact] = await owner
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning({ id: contacts.id });
    const [doc] = await owner
      .insert(documents)
      .values({
        orgId,
        kind: "invoice",
        direction: "sale",
        typeCode: "380",
        origin: "manual",
        issuer: "opentab",
        status: "void",
        contactId: contact.id,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        amountsMode: "computed",
      })
      .returning({ id: documents.id });
    await owner.insert(submissions).values({
      orgId,
      countryCode: "GR",
      kind: "stub",
      documentId: doc.id,
      status: STATUS.CONFIRMED,
      externalId: "MARK-9",
      attemptCount: 1,
    });
    return doc.id;
  }

  /** How many statements queue on a row lock of the document table. */
  async function blocked() {
    const rows = await holder.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity
          where cardinality(pg_blocking_pids(pid)) > 0
            and query ilike '%from "document"%for update%'`,
    );
    return (rows as unknown as { n: number }[])[0]?.n ?? 0;
  }

  beforeAll(async () => {
    if (!enabled) return;
    owner = createDb(process.env.DATABASE_URL!, { max: 6 });
    holder = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.insert(organisations).values(
      orgs.map((id) => ({
        id,
        name: "Race",
        slug: `cancel-${id}`,
        countryCode: "GR",
      })),
    );
    await owner.insert(countryIntegrationCredentials).values(
      orgs.map((orgId) => ({
        orgId,
        countryCode: "GR",
        kind: "stub",
        configJson: {},
        isActive: true,
      })),
    );
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        { kind: "stub", label: "Stub", requiresCredentials: false, cancel },
      ],
    });
  });
  afterAll(async () => {
    if (!enabled) return;
    for (const table of [
      submissions,
      countryIntegrationCredentials,
      documents,
      contacts,
    ]) {
      await owner.delete(table).where(inArray(table.orgId, orgs));
    }
    await owner.delete(organisations).where(inArray(organisations.id, orgs));
    await owner.$client.end();
    await holder.$client.end();
  });

  it("two cancels queued on the document lock make one call, the other is told it is running", async () => {
    cancel.mockReset().mockResolvedValue({ ok: true });
    const id = await voidInvoice(orgs[0]);
    const gate = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const held = holder.transaction(async (tx) => {
      await tx.execute(
        sql`select 1 from "document" where id = ${id} for update`,
      );
      locked.resolve();
      await gate.promise;
    });
    await locked.promise;
    const both = Promise.all([cancelAs(orgs[0], id), cancelAs(orgs[0], id)]);
    for (let i = 0; i < 100 && (await blocked()) < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    // Forced overlap: both are past the read and wait on the lock.
    expect(await blocked()).toBe(2);
    gate.resolve();
    await held;
    const results = (await both).flat();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toMatchObject([
      { errorCode: "CANCEL_IN_PROGRESS" },
    ]);
    const [row] = await owner
      .select()
      .from(submissions)
      .where(eq(submissions.documentId, id));
    expect(row.status).toBe(STATUS.CANCELLED);
  });

  it("another organisation's invoice is not found, as opentab_app", async () => {
    cancel.mockReset().mockResolvedValue({ ok: true });
    const id = await voidInvoice(orgs[0]);
    expect(await cancelAs(orgs[1], id)).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_FOUND" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
  });
});
