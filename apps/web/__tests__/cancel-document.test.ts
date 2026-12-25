import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { createDocument, type NewDocument } from "@/lib/books";
import { asApp, createOrg } from "./books/writer-fixtures";

// The integration is a stub: nothing here calls a tax authority.
const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/db", () => ({
  get db(): never {
    throw new Error("the shared db must not be used by cancelDocument");
  },
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { cancelDocument } from "../lib/country/cancel-invoice";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
const cancel = vi.fn();

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  await db.insert(countryIntegrationCredentials).values({
    orgId: orgA,
    countryCode: "GR",
    kind: "stub",
    configJson: {},
    isActive: true,
  });
  cancel.mockResolvedValue({ ok: true });
  getProviderMock.mockReturnValue({
    code: "GR",
    integrations: [
      { kind: "stub", label: "Stub", requiresCredentials: false, cancel },
    ],
  });
});
afterAll(() => teardown());

async function issue(over: Partial<NewDocument> = {}) {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId: orgA, displayName: "Client" })
    .returning({ id: contacts.id });
  const input: NewDocument = {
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
          unitPrice: "10.00",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    },
    ...over,
  };
  const { id } = await asApp(db, orgA, (tx) => createDocument(tx, input));
  await db.insert(submissions).values({
    orgId: orgA,
    countryCode: "GR",
    kind: "stub",
    documentId: id,
    status: STATUS.CONFIRMED,
    externalId: "MARK-5",
    attemptCount: 1,
  });
  return id;
}

const cancelAs = (orgId: string, documentId: string) =>
  inOrg(
    { orgId },
    (tx) =>
      cancelDocument(tx, documentId, {
        id: orgId,
        taxId: "1",
        countryCode: "GR",
      }),
    { base: db },
  );

describe("cancelDocument", () => {
  it("only an invoice of the organisation, issued by OpenTab, reaches the integration", async () => {
    const credit = await issue({ kind: "credit_note", reason: "return" });
    const elsewhere = await issue();
    await db
      .update(documents)
      .set({ issuer: "external", seriesId: null })
      .where(eq(documents.id, elsewhere));
    const mine = await issue();
    expect(await cancelAs(orgA, credit)).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_KIND_NOT_SUPPORTED" },
    ]);
    expect(await cancelAs(orgA, elsewhere)).toMatchObject([{ ok: false }]);
    expect(await cancelAs(orgB, mine)).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_FOUND" },
    ]);
    expect(await cancelAs(orgA, randomUUID())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_FOUND" },
    ]);
    expect(cancel).not.toHaveBeenCalled();
    expect(await cancelAs(orgA, mine)).toMatchObject([{ ok: true }]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
