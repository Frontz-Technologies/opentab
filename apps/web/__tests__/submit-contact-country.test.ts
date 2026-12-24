import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  CREDIT_NOTE_REASON,
  INVOICE_STATUS,
  CREDIT_NOTE_STATUS,
} from "@opentab/db/schema";

// myDATA needs the client's country, which invoices and credit notes do not
// snapshot; buildInput reads it from the contact in the document's org.

const { dbHolder, getProviderMock, recordActivityMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getProviderMock: vi.fn(),
  recordActivityMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));

import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";
import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("submit passes the client's location to plugins", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let ownContactId: string;
  let foreignOrgContactId: string;

  const submitInvoice = vi.fn().mockResolvedValue({ ok: true });
  const submitCreditNote = vi.fn().mockResolvedValue({ ok: true });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a-country", countryCode: "GR" })
      .returning();
    const [other] = await ctx.db
      .insert(organisations)
      .values({ name: "Org B", slug: "org-b-country", countryCode: "GR" })
      .returning();
    orgId = org.id;

    const [own] = await ctx.db
      .insert(contacts)
      .values({
        orgId,
        displayName: "Beispiel GmbH",
        countryCode: "DE",
        city: "Berlin",
        postalCode: "10115",
      })
      .returning();
    ownContactId = own.id;

    const [foreign] = await ctx.db
      .insert(contacts)
      .values({
        orgId: other.id,
        displayName: "Other Org Client",
        countryCode: "US",
        city: "Austin",
        postalCode: "73301",
      })
      .returning();
    foreignOrgContactId = foreign.id;

    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submit: submitInvoice,
          submitCreditNote,
        },
      ],
    });
  });

  afterAll(async () => {
    await teardown();
  });

  const org = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });

  async function makeInvoice(contactId: string, number: string) {
    const [inv] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId,
        invoiceNumber: number,
        issueDate: "2026-04-25",
        contactName: "Client",
        status: INVOICE_STATUS.SENT,
      })
      .returning();
    return inv.id;
  }

  async function makeCreditNote(contactId: string, number: string) {
    const [cn] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: number,
        issueDate: "2026-04-25",
        contactName: "Client",
        status: CREDIT_NOTE_STATUS.SENT,
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    return cn.id;
  }

  it("invoice: passes the contact's country, city, postal code and name", async () => {
    const id = await makeInvoice(ownContactId, "INV-1");
    await submitInvoiceThroughPlugins(id, org());
    expect(submitInvoice.mock.lastCall![0].invoice).toMatchObject({
      contactName: "Client",
      contactCountryCode: "DE",
      contactCity: "Berlin",
      contactPostalCode: "10115",
    });
  });

  it("invoice: does not read a contact that belongs to another org", async () => {
    const id = await makeInvoice(foreignOrgContactId, "INV-2");
    await submitInvoiceThroughPlugins(id, org());
    expect(submitInvoice.mock.lastCall![0].invoice).toMatchObject({
      contactCountryCode: null,
      contactCity: null,
      contactPostalCode: null,
    });
  });

  it("credit note: passes the contact's country, city and postal code", async () => {
    const id = await makeCreditNote(ownContactId, "CN-1");
    await submitCreditNoteThroughPlugins(id, org());
    expect(submitCreditNote.mock.lastCall![0].creditNote).toMatchObject({
      contactName: "Client",
      contactCountryCode: "DE",
      contactCity: "Berlin",
      contactPostalCode: "10115",
    });
  });

  it("credit note: does not read a contact that belongs to another org", async () => {
    const id = await makeCreditNote(foreignOrgContactId, "CN-2");
    await submitCreditNoteThroughPlugins(id, org());
    expect(submitCreditNote.mock.lastCall![0].creditNote).toMatchObject({
      contactCountryCode: null,
    });
  });
});
