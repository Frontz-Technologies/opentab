/**
 * Two send jobs for one document at once, on real PostgreSQL (PGlite has one
 * connection). Runs only with TENANCY_PG=1; CI fails the file without it. The
 * integration is a stub: no tax authority is contacted.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb } from "@opentab/db";
import {
  contacts,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  organisations,
} from "@opentab/db/schema";
import { createDocument } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country/provider", () => ({
  getCountryProvider: getProviderMock,
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
vi.stubGlobal(
  "fetch",
  vi.fn(() => {
    throw new Error("a real host was called");
  }),
);

import { db } from "@/lib/db";
import { processSendDocument } from "@/lib/worker/send-document";

const job = (orgId: string, documentId: string) =>
  processSendDocument(
    { orgId, documentId, userId: null, task: "send" },
    { inOrg: (fn, o) => inOrg({ orgId, userId: o?.userId }, fn) },
  );

describe.skipIf(!enabled)("T-25: two send jobs for one document", () => {
  const submit = vi.fn();
  let orgA: string;
  let orgB: string;
  let documentId: string;

  beforeAll(async () => {
    const make = async () => {
      const slug = `job-once-${randomUUID()}`;
      const [{ id }] = await db
        .insert(organisations)
        .values({
          name: slug,
          slug,
          timeZone: "Europe/Athens",
          countryCode: "GR",
          defaultCurrency: "EUR",
        })
        .returning({ id: organisations.id });
      return id;
    };
    orgA = await make();
    orgB = await make();
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: orgA, displayName: "Client" })
      .returning({ id: contacts.id });
    ({ id: documentId } = await inOrg({ orgId: orgA }, (tx) =>
      createDocument(tx, {
        orgId: orgA,
        kind: "invoice",
        origin: "import",
        status: "issued",
        contactId: contact.id,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            {
              name: "Work",
              quantity: "1",
              unitPrice: "10.02",
              taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
            },
          ],
        },
      }),
    ));
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        { kind: "stub", label: "Stub", requiresCredentials: false, submit },
      ],
    });
  });

  afterAll(async () => {
    if (!enabled) return;
    await db.delete(organisations).where(eq(organisations.id, orgA));
    await db.delete(organisations).where(eq(organisations.id, orgB));
  });

  it("makes one submit call and one confirmed attempt when both jobs wait on the row; neither throws", async () => {
    submit.mockResolvedValue({ ok: true, externalId: "MARK-1" });
    // A third connection holds the document row until both jobs wait behind
    // it: the overlap is forced, not left to timing.
    const holder = createDb(process.env.DATABASE_URL!, { max: 1 });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let pid = 0;
    const locked = holder.transaction(async (tx) => {
      await tx.execute(
        sql`select id from document where id = ${documentId} for update`,
      );
      pid = await backendPid(tx as never);
      await held;
    });
    await vi.waitFor(() => expect(pid).toBeGreaterThan(0), { timeout: 15_000 });
    const both = Promise.all([job(orgA, documentId), job(orgA, documentId)]);
    try {
      await vi.waitFor(
        async () => expect(await waitingBehind(db, pid)).toBe(2),
        { timeout: 15_000 },
      );
    } finally {
      release();
    }
    await locked;
    const [a, b] = await both;
    await holder.$client.end();
    expect(submit).toHaveBeenCalledTimes(1);
    expect([a[0].ok, b[0].ok].sort()).toEqual([false, true]);
    const loser = a[0].ok ? b[0] : a[0];
    expect(["SEND_IN_PROGRESS", "SEND_ALREADY_CONFIRMED"]).toContain(
      loser.errorCode,
    );
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.documentId, documentId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "MARK-1",
    });
  }, 60_000);

  it("a job of another organisation finds no document: nothing is called", async () => {
    submit.mockClear();
    const results = await job(orgB, documentId);
    expect(results).toMatchObject([{ ok: false, error: "Not found" }]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("a confirmed document is not sent again by a later job", async () => {
    submit.mockClear();
    const results = await job(orgA, documentId);
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_ALREADY_CONFIRMED" },
    ]);
    expect(submit).not.toHaveBeenCalled();
  });
});
