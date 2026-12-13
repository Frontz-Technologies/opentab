import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  invoiceSequences,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";

// The exact numbers invoices, credit notes and quotes get for each kind of
// numbering setup. Pins the output, so a change in how the numbers are
// allocated cannot change them.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { assignInvoiceNumberIfMissing } from "@/lib/invoicing/assign-invoice-number";
import { assignCreditNoteNumberIfMissing } from "@/lib/invoicing/credit-note-numbering";
import { createQuote } from "@/app/(app)/quotes/actions";

type SeqType = "invoice" | "credit_note" | "quote";
type Setup = {
  name: string;
  row: Partial<typeof invoiceSequences.$inferInsert> | null;
  expected: (year: number) => [string, string];
};

const year = new Date().getFullYear();

const SETUPS: Record<SeqType, Setup[]> = {
  invoice: [
    {
      name: "default prefix",
      row: null,
      expected: () => ["INV-0001", "INV-0002"],
    },
    {
      name: "custom prefix",
      row: { prefix: "FT-" },
      expected: () => ["FT-0001", "FT-0002"],
    },
    {
      name: "digit count and start number",
      row: { prefix: "A", digitCount: 6, nextNumber: 41 },
      expected: () => ["A000041", "A000042"],
    },
    {
      name: "include year",
      row: { prefix: "INV-", includeYear: true },
      expected: (y) => [`INV-${y}-0001`, `INV-${y}-0002`],
    },
    {
      name: "pattern",
      row: { prefix: "INV", pattern: "{prefix}/{counter:3}" },
      expected: () => ["INV/001", "INV/002"],
    },
    {
      name: "pattern over include year",
      row: { prefix: "X", includeYear: true, pattern: "{prefix}-{counter}" },
      expected: () => ["X-1", "X-2"],
    },
  ],
  credit_note: [
    {
      name: "default prefix",
      row: null,
      expected: () => ["CN-0001", "CN-0002"],
    },
    {
      name: "custom prefix",
      row: { prefix: "CR-" },
      expected: () => ["CR-0001", "CR-0002"],
    },
    {
      name: "digit count and start number",
      row: { prefix: "A", digitCount: 6, nextNumber: 41 },
      expected: () => ["A000041", "A000042"],
    },
    {
      name: "include year",
      row: { prefix: "CN-", includeYear: true },
      expected: (y) => [`CN-${y}-0001`, `CN-${y}-0002`],
    },
    {
      name: "pattern set on the sequence row",
      row: { prefix: "CN", pattern: "{prefix}/{counter:3}" },
      // Credit notes follow the pattern like invoices and quotes.
      expected: () => ["CN/001", "CN/002"],
    },
  ],
  quote: [
    {
      name: "default prefix",
      row: null,
      expected: () => ["QTE-0001", "QTE-0002"],
    },
    {
      name: "custom prefix",
      row: { prefix: "Q-" },
      expected: () => ["Q-0001", "Q-0002"],
    },
    {
      name: "digit count and start number",
      row: { prefix: "A", digitCount: 6, nextNumber: 41 },
      expected: () => ["A000041", "A000042"],
    },
    {
      name: "include year",
      row: { prefix: "QTE-", includeYear: true },
      expected: (y) => [`QTE-${y}-0001`, `QTE-${y}-0002`],
    },
    {
      name: "pattern",
      row: { prefix: "QT", pattern: "{prefix}/{counter:3}" },
      expected: () => ["QT/001", "QT/002"],
    },
  ],
};

describe("document numbers by numbering setup", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function newOrg(type: SeqType, row: Setup["row"]) {
    const db = dbHolder.current;
    n += 1;
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org", slug: `pin-${type}-${n}`, countryCode: "GR" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org.id, displayName: "Client" })
      .returning();
    if (row) {
      await db
        .insert(invoiceSequences)
        .values({ orgId: org.id, type, prefix: "", ...row });
    }
    return { orgId: org.id, contactId: contact.id };
  }

  async function nextInvoice(orgId: string, contactId: string) {
    const [inv] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId,
        contactName: "Client",
        invoiceNumber: null,
        issueDate: "2026-04-25",
      })
      .returning({ id: invoices.id });
    return assignInvoiceNumberIfMissing(inv.id, orgId, dbHolder.current);
  }

  async function nextCreditNote(orgId: string, contactId: string) {
    const [cn] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        status: CREDIT_NOTE_STATUS.DRAFT,
        creditNoteNumber: null,
        issueDate: "2026-04-25",
        contactName: "Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning({ id: creditNotes.id });
    return assignCreditNoteNumberIfMissing(cn.id, orgId, dbHolder.current);
  }

  async function nextQuote(orgId: string, contactId: string) {
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
        fiscalYearStart: 1,
        setupCompletedSteps: [],
        isDemo: false,
      },
    });
    const fd = new FormData();
    fd.set("contactId", contactId);
    fd.set("issueDate", "2026-04-01");
    fd.set("currencyCode", "EUR");
    fd.set("contactName", "Client");
    fd.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Item",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0.00",
        },
      ]),
    );
    const result = await createQuote(fd);
    if (!result.success || !result.quote) throw new Error("create failed");
    return result.quote.quoteNumber;
  }

  const allocators = {
    invoice: nextInvoice,
    credit_note: nextCreditNote,
    quote: nextQuote,
  } as const;

  for (const type of Object.keys(SETUPS) as SeqType[]) {
    describe(type, () => {
      for (const setup of SETUPS[type]) {
        it(`${setup.name}`, async () => {
          const { orgId, contactId } = await newOrg(type, setup.row);
          const alloc = allocators[type];
          const first = await alloc(orgId, contactId);
          const second = await alloc(orgId, contactId);
          expect([first, second]).toEqual(setup.expected(year));
          const [seq] = await dbHolder.current
            .select()
            .from(invoiceSequences)
            .where(
              and(
                eq(invoiceSequences.orgId, orgId),
                eq(invoiceSequences.type, type),
              ),
            );
          expect(seq.nextNumber).toBe((setup.row?.nextNumber ?? 1) + 2);
        });
      }
    });
  }
});
