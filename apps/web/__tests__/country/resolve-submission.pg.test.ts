/**
 * A person's answer about an unclear send against other writers of the same
 * attempt, on real PostgreSQL with a forced overlap (a second connection holds
 * the row until the answer waits behind it). PGlite has one connection, so it
 * cannot overlap them. Runs only with TENANCY_PG=1 and DATABASE_URL naming a
 * migrated database owned by a superuser; CI fails the file when TENANCY_PG is
 * missing. No tax authority is contacted: the integration has no lookup.
 */
import { numberColumns } from "@/lib/books";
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

import {
  applyResolution,
  prepareResolution,
} from "@/lib/country/resolve-submission";
import { storeOutcome } from "@/lib/country/submit-outcome";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { testOrg } from "@opentab/db/test-utils";

const MARK = "400001234567890";
const SENT = new Date("2026-03-11T10:00:00.000Z");

describe.skipIf(!enabled)("an answer about an unclear send, overlapped", () => {
  let owner: ReturnType<typeof createDb>;
  let holder: ReturnType<typeof createDb>;
  const orgs = [randomUUID(), randomUUID()];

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

  async function unclearInvoice(
    orgId: string,
    over: Partial<typeof submissions.$inferInsert> = {},
  ) {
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
        status: "issued",
        ...numberColumns(`INV-${randomUUID().slice(0, 8)}`),
        contactId: contact.id,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        amountsMode: "computed",
      })
      .returning({ id: documents.id });
    const [row] = await owner
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        documentId: doc.id,
        status: STATUS.FAILED,
        errorCode: "SEND_UNCLEAR",
        attemptCount: 1,
        createdAt: SENT,
        updatedAt: SENT,
        ...over,
      })
      .returning({ id: submissions.id });
    return { documentId: doc.id, submissionId: row.id };
  }

  const state = async (id: string) =>
    (await owner.select().from(submissions).where(eq(submissions.id, id)))[0];

  /** One answer as the capability makes it: the read first, the write under the lock. */
  const prepared = (orgId: string, documentId: string) =>
    prepareResolution(
      { orgId, documentId, integration: "stub" },
      { inOrg: asOrg, providerOf: getProviderMock },
    );
  const apply = (
    orgId: string,
    documentId: string,
    pre: Awaited<ReturnType<typeof prepared>>,
    answer: "absent" | "present",
  ) =>
    asOrg({ orgId }, (tx) =>
      applyResolution(
        tx,
        {
          orgId,
          kind: "invoice",
          documentId,
          integration: "stub",
          answer,
          externalId: answer === "present" ? MARK : undefined,
          userId: null,
          now: new Date(),
        },
        pre,
      ),
    ).then(
      () => "ok",
      (e: { reason?: string }) => e.reason ?? String(e),
    );

  /** Holds `lock` on one connection until `release()`; resolves with its backend id. */
  async function hold(
    work: (tx: Db) => Promise<void>,
  ): Promise<{ pid: number; release: () => Promise<void> }> {
    const gate = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<number>();
    const held = holder.transaction(async (tx) => {
      await work(tx as unknown as Db);
      locked.resolve(await backendPid(tx));
      await gate.promise;
    });
    const pid = await locked.promise;
    return {
      pid,
      release: async () => {
        gate.resolve();
        await held;
      },
    };
  }
  const waitFor = (pid: number, n: number) =>
    vi.waitFor(async () => expect(await waitingBehind(holder, pid)).toBe(n), {
      timeout: 10_000,
    });

  beforeAll(async () => {
    if (!enabled) return;
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    holder = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.insert(organisations).values(
      orgs.map((id) =>
        testOrg({
          id,
          name: "Race",
          slug: `resolve-${id}`,
          countryCode: "GR",
        }),
      ),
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
        {
          kind: "stub",
          label: "Stub",
          externalIdPattern: /^[1-9][0-9]{0,18}$/,
        },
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

  it("two answers at once: one is stored, the other is told it changed; the row stays", async () => {
    const { documentId, submissionId } = await unclearInvoice(orgs[0]);
    const [a, b] = [
      await prepared(orgs[0], documentId),
      await prepared(orgs[0], documentId),
    ];
    const h = await hold(async (tx) => {
      await tx.execute(
        sql`select 1 from "document" where id = ${documentId} for update`,
      );
    });
    const both = Promise.all([
      apply(orgs[0], documentId, a, "absent"),
      apply(orgs[0], documentId, b, "present"),
    ]);
    // Forced overlap: both are past their read and wait on the document lock.
    await waitFor(h.pid, 2);
    await h.release();
    const results = await both;
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "changed_elsewhere")).toHaveLength(1);
    const row = await state(submissionId);
    const winner = results[0] === "ok" ? "absent" : "present";
    expect(row.status).toBe(
      winner === "absent" ? STATUS.FAILED : STATUS.CONFIRMED,
    );
    expect(row.attemptCount).toBe(1);
    expect(
      await owner
        .select({ id: submissions.id })
        .from(submissions)
        .where(eq(submissions.documentId, documentId)),
    ).toHaveLength(1);
  });

  it("an answer against a running send: the send's confirmation is never overwritten", async () => {
    const token = new Date(Date.now() - 20 * 60_000);
    const { documentId, submissionId } = await unclearInvoice(orgs[0], {
      status: STATUS.PENDING,
      errorCode: null,
      attemptCount: 0,
      createdAt: token,
      updatedAt: token,
    });
    const pre = await prepared(orgs[0], documentId);
    // The send job's own write, not yet committed: it holds the attempt row.
    const send = await hold(async (tx) => {
      await tx.execute(
        sql`update country_integration_submission set status = ${STATUS.CONFIRMED}, external_id = ${MARK}, attempt_count = 1 where id = ${submissionId}`,
      );
    });
    const answered = apply(orgs[0], documentId, pre, "absent");
    await waitFor(send.pid, 1);
    await send.release();
    expect(await answered).toBe("changed_elsewhere");
    expect(await state(submissionId)).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
    });
    expect((await state(submissionId)).requestJson).toBeNull();
  });

  it("the answer first, then the late success of the send: the MARK is stored", async () => {
    const token = new Date(Date.now() - 20 * 60_000);
    const { documentId, submissionId } = await unclearInvoice(orgs[0], {
      status: STATUS.PENDING,
      errorCode: null,
      attemptCount: 0,
      createdAt: token,
      updatedAt: token,
    });
    expect(
      await apply(
        orgs[0],
        documentId,
        await prepared(orgs[0], documentId),
        "absent",
      ),
    ).toBe("ok");
    const stored = await owner.transaction((tx) =>
      storeOutcome(
        tx as unknown as Db,
        orgs[0],
        { submissionId, documentId, token, issuer: null },
        { ok: true, externalId: MARK },
        undefined,
        async () => {},
      ),
    );
    expect(stored).toBe("stored");
    expect(await state(submissionId)).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      errorCode: null,
      attemptCount: 1,
    });
  });

  it("an answer against a cancel job that claimed the unclear row: the claim stays", async () => {
    const { documentId, submissionId } = await unclearInvoice(orgs[0]);
    const pre = await prepared(orgs[0], documentId);
    // The cancel's check claims the unclear attempt, as `settleUnclear` does.
    const claim = await hold(async (tx) => {
      await tx.execute(
        sql`update country_integration_submission set status = ${STATUS.PENDING}, updated_at = now() where id = ${submissionId}`,
      );
    });
    const answered = apply(orgs[0], documentId, pre, "present");
    await waitFor(claim.pid, 1);
    await claim.release();
    expect(await answered).toBe("changed_elsewhere");
    expect(await state(submissionId)).toMatchObject({
      status: STATUS.PENDING,
      externalId: null,
    });
  });

  it("another organisation's document is not found, as opentab_app", async () => {
    const { documentId, submissionId } = await unclearInvoice(orgs[0]);
    const pre = await prepared(orgs[1], documentId);
    expect(await apply(orgs[1], documentId, pre, "absent")).toBe("not_found");
    expect((await state(submissionId)).errorCode).toBe("SEND_UNCLEAR");
  });
});
