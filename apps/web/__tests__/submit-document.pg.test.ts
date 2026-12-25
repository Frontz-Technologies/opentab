/**
 * Two sends of one document at once, on real PostgreSQL (PGlite has one
 * connection). Runs only with TENANCY_PG=1; CI fails the file without it. The
 * integration is a stub: no tax authority is contacted.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  contacts,
  countryIntegrationSubmissions as submissions,
  organisations,
} from "@opentab/db/schema";
import { createDocument } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { db } from "@/lib/db";
import { submitDocument } from "@/lib/country/submit-document";

describe.skipIf(!enabled)("T-25: two jobs for one document", () => {
  const submit = vi.fn();
  let orgId: string;
  let documentId: string;

  beforeAll(async () => {
    const slug = `doc-once-${randomUUID()}`;
    [{ id: orgId }] = await db
      .insert(organisations)
      .values({ name: slug, slug, countryCode: "GR", defaultCurrency: "EUR" })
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

  it("makes one submit call and one confirmed attempt", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    submit.mockImplementation(async () => {
      await held;
      return { ok: true, externalId: "MARK-1" };
    });
    const run = () =>
      submitDocument({ orgId, documentId, userId: null }, { inOrg });
    const both = Promise.all([run(), run()]);
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    release();
    const [a, b] = await both;
    expect(submit).toHaveBeenCalledTimes(1);
    expect([a[0].ok, b[0].ok].sort()).toEqual([false, true]);
    const rows = await db
      .select()
      .from(submissions)
      .where(eq(submissions.documentId, documentId));
    expect(rows).toHaveLength(1);
  });
});
