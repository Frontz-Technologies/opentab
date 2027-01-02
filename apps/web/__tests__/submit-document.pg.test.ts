/**
 * Two sends of one document at once, on real PostgreSQL (PGlite has one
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
  organisations,
} from "@opentab/db/schema";
import { createDocument } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country/provider", () => ({
  getCountryProvider: getProviderMock,
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { db } from "@/lib/db";
import { submitDocument } from "@/lib/country/submit-document";
import { backendPid, waitingBehind } from "./helpers/pg-waiters";

describe.skipIf(!enabled)("T-25: two jobs for one document", () => {
  const submit = vi.fn();
  let orgId: string;
  let documentId: string;

  beforeAll(async () => {
    const slug = `doc-once-${randomUUID()}`;
    [{ id: orgId }] = await db
      .insert(organisations)
      .values({
        name: slug,
        slug,
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning({ id: organisations.id });
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning({ id: contacts.id });
    ({ id: documentId } = await inOrg({ orgId }, (tx) =>
      createDocument(tx, {
        orgId,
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
    if (enabled)
      await db.delete(organisations).where(eq(organisations.id, orgId));
  });

  it("makes one submit call and one confirmed attempt when both sends wait on the row", async () => {
    submit.mockResolvedValue({ ok: true, externalId: "MARK-1" });
    // A third connection holds the document row, so both sends reach the lock
    // and wait there: the overlap is forced, not left to timing.
    const holder = createDb(process.env.DATABASE_URL!, { max: 1 });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holding = Promise.withResolvers<number>();
    const locked = holder.transaction(async (tx) => {
      await tx.execute(
        sql`select id from document where id = ${documentId} for update`,
      );
      holding.resolve(await backendPid(tx));
      await held;
    });
    const holderPid = await holding.promise;
    const run = () =>
      submitDocument({ orgId, documentId, userId: null }, { inOrg });
    const both = Promise.all([run(), run()]);
    try {
      await vi.waitFor(
        async () => expect(await waitingBehind(db, holderPid)).toBe(2),
        {
          timeout: 15_000,
        },
      );
    } finally {
      release();
    }
    await locked;
    const [a, b] = await both;
    await holder.$client.end();
    expect(submit).toHaveBeenCalledTimes(1);
    expect([a[0].ok, b[0].ok].sort()).toEqual([false, true]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.documentId, documentId));
    expect(rows).toHaveLength(1);
  }, 60_000);
});

describe.skipIf(!enabled)(
  "E-2: a lookup that stalls while another send takes over",
  () => {
    const submit = vi.fn();
    const findSent = vi.fn();
    let orgId: string;
    let documentId: string;

    beforeAll(async () => {
      const slug = `doc-takeover-${randomUUID()}`;
      [{ id: orgId }] = await db
        .insert(organisations)
        .values({
          name: slug,
          slug,
          timeZone: "Europe/Athens",
          countryCode: "GR",
          defaultCurrency: "EUR",
          taxId: "123456789",
        })
        .returning({ id: organisations.id });
      const [contact] = await db
        .insert(contacts)
        .values({ orgId, displayName: "Client" })
        .returning({ id: contacts.id });
      ({ id: documentId } = await inOrg({ orgId }, (tx) =>
        createDocument(tx, {
          orgId,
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
          {
            kind: "stub",
            label: "Stub",
            requiresCredentials: false,
            submit,
            findSent,
          },
        ],
      });
    });

    afterAll(async () => {
      if (enabled)
        await db.delete(organisations).where(eq(organisations.id, orgId));
    });

    it("the stalled lookup sends nothing and a late unknown keeps the confirmed copy", async () => {
      submit.mockResolvedValue({ ok: true, externalId: "MARK-T" });
      await db.insert(submissions).values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        documentId,
        status: 1,
        requestJson: { sentIssuer: { taxId: "123456789", country: "GR" } },
        updatedAt: new Date(Date.now() - 16 * 60 * 1000),
      });
      const run = () =>
        submitDocument({ orgId, documentId, userId: null }, { inOrg });
      let release!: () => void;
      const stalled = new Promise<void>((r) => (release = r));
      let entered!: () => void;
      const inLookup = new Promise<void>((r) => (entered = r));
      findSent.mockReset();
      findSent.mockImplementationOnce(async () => {
        entered();
        await stalled;
        return { state: "unknown" };
      });
      const first = run();
      await inLookup;
      // The first call's claim goes stale while its lookup waits: a second send takes over.
      await db
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
        .where(eq(submissions.documentId, documentId));
      findSent.mockResolvedValue({ state: "not_found" });
      const second = await run();
      release();
      const late = await first;
      expect(second[0].ok).toBe(true);
      expect(late[0]).toMatchObject({
        ok: false,
        errorCode: "SEND_IN_PROGRESS",
      });
      expect(submit).toHaveBeenCalledTimes(1);
      const rows = await db
        .select()
        .from(submissions)
        .where(eq(submissions.documentId, documentId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 3, externalId: "MARK-T" });
    }, 60_000);
  },
);
