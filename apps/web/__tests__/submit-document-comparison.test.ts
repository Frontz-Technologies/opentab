/**
 * The same sale sent by the old path (invoice and credit note tables) and by
 * `submitDocument`: what reaches the Greek mapping and the XML it builds.
 * Sixteen fictional cases. Every difference must be one named in WANTED.
 * The transport is a mock: nothing here contacts a tax authority, and a real
 * host fails the test.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  creditNoteItems,
  creditNotes,
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  invoiceItems,
  invoices,
  INVOICE_STATUS,
  organisations,
} from "@opentab/db/schema";
import { buildInvoicesDoc } from "@opentab/country-gr/mydata";
import { inOrg } from "@/lib/tenancy";
import {
  createDocument,
  createDocumentLink,
  unitCodeFor,
  type NewDocument,
} from "@/lib/books";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { asApp } from "./books/writer-fixtures";
import { CASES, type ComparisonCase } from "./helpers/submit-comparison-cases";

const { dbHolder, getProviderMock, sendMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  getProviderMock: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
  recordActivityInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: class {
    sendInvoices = sendMock;
  },
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
vi.stubGlobal(
  "fetch",
  vi.fn(() => {
    throw new Error("a real host was called");
  }),
);

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";
import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";
import { submitDocument } from "../lib/country/submit-document";

/** The mark the mocked authority gives every document: the new path sends the parent first. */
const PARENT_MARK = "400000000099";
const CREDENTIALS = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox",
};

/** What one path handed to the mapping and what the mapping built. */
interface Sent {
  input: unknown;
  xml: string;
}

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let seq = 0;
let lastInput: unknown;
let lastXml = "";

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgId = randomUUID();
  await db.insert(organisations).values({
    id: orgId,
    name: "Org",
    slug: `o-${orgId}`,
    defaultCurrency: "EUR",
    countryCode: "GR",
    taxId: "123456789",
  });
  await db.insert(countryIntegrationCredentials).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    configJson: CREDENTIALS,
    isActive: true,
  });
  sendMock.mockImplementation(
    async (sent: Parameters<typeof buildInvoicesDoc>[0]) => {
      lastXml = buildInvoicesDoc(sent);
      return {
        results: [
          {
            statusCode: "Success",
            invoiceMark: "400000000099",
            invoiceUid: "UID",
          },
        ],
        requestXml: lastXml,
        responseXml: "<r/>",
      };
    },
  );
  // The real Greek mapping, with the input it receives recorded.
  getProviderMock.mockReturnValue({
    code: "GR",
    integrations: [
      {
        ...MydataIntegration,
        submit: async (input: unknown) => {
          lastInput = input;
          return MydataIntegration.submit!(input as never);
        },
        submitCreditNote: async (input: unknown) => {
          lastInput = input;
          return MydataIntegration.submitCreditNote!(input as never);
        },
      },
    ],
  });
});
afterAll(() => teardown());

async function contactOf(c: ComparisonCase) {
  const [row] = await db
    .insert(contacts)
    .values({
      orgId,
      displayName: c.counterparty.name,
      countryCode: c.counterparty.country,
      postalCode: c.counterparty.postalCode,
      city: c.counterparty.city,
    })
    .returning({ id: contacts.id });
  return row.id;
}

const lineRows = (c: ComparisonCase) =>
  c.lines.map((l, i) => ({
    sortOrder: i,
    name: l.name,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    unit: l.unit,
    taxRate: l.taxRate,
    ...(({ taxAmount, lineTotal }) => ({ taxAmount, lineTotal }))(
      calculateLineTotal({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRate: l.taxRate,
        usesInclusiveTax: c.pricesIncludeTax,
      }),
    ),
  }));

/** The old path: rows of the invoice (or credit note) tables, sent by the old function. */
async function sendOld(c: ComparisonCase, number: string): Promise<Sent> {
  const contactId = await contactOf(c);
  const totals = calculateInvoiceTotals(
    c.lines.map((l) => ({
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxRate: l.taxRate,
    })),
    c.pricesIncludeTax,
  );
  const header = {
    orgId,
    contactId,
    issueDate: "2026-02-10",
    currencyCode: c.currency,
    exchangeRate: c.exchangeRate,
    subtotal: totals.subtotal,
    taxAmount: totals.taxAmount,
    total: totals.total,
    contactName: c.counterparty.name,
    contactVatNumber: c.counterparty.taxId,
  };
  const items = lineRows(c);
  const org = { id: orgId, taxId: "123456789", countryCode: "GR" };
  if (!c.creditNote) {
    const [inv] = await db
      .insert(invoices)
      .values({
        ...header,
        invoiceNumber: number,
        status: INVOICE_STATUS.SENT,
        usesInclusiveTax: c.pricesIncludeTax,
      })
      .returning({ id: invoices.id });
    await db
      .insert(invoiceItems)
      .values(items.map((i) => ({ ...i, invoiceId: inv.id })));
    await submitInvoiceThroughPlugins(inv.id, org);
    return take();
  }
  const [parent] = await db
    .insert(invoices)
    .values({
      ...header,
      invoiceNumber: `P-${number}`,
      status: INVOICE_STATUS.SENT,
      usesInclusiveTax: c.pricesIncludeTax,
    })
    .returning({ id: invoices.id });
  await db.insert(submissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    invoiceId: parent.id,
    status: STATUS.CONFIRMED,
    externalId: PARENT_MARK,
    attemptCount: 1,
  });
  const [cn] = await db
    .insert(creditNotes)
    .values({
      ...header,
      creditNoteNumber: number,
      invoiceId: parent.id,
      status: CREDIT_NOTE_STATUS.SENT,
      reason: CREDIT_NOTE_REASON.RETURN,
    })
    .returning({ id: creditNotes.id });
  await db
    .insert(creditNoteItems)
    .values(items.map((i) => ({ ...i, creditNoteId: cn.id })));
  await submitCreditNoteThroughPlugins(cn.id, org);
  return take();
}

/** What the last send handed over, then cleared for the next one. */
function take(): Sent {
  const sent = { input: lastInput, xml: lastXml };
  lastInput = undefined;
  lastXml = "";
  return sent;
}

/** The new path: issued documents, sent by `submitDocument`. */
async function sendNew(c: ComparisonCase, number: string): Promise<Sent> {
  const contactId = await contactOf(c);
  const base = (over: Partial<NewDocument>): NewDocument => ({
    orgId,
    kind: "invoice",
    origin: "import",
    status: "issued",
    contactId,
    number,
    counterpartyName: c.counterparty.name,
    counterpartyTaxId: c.counterparty.taxId,
    counterpartyCountry: c.counterparty.country,
    counterpartyDetails: {
      postalCode: c.counterparty.postalCode,
      city: c.counterparty.city,
    },
    issueDate: "2026-02-10",
    currencyCode: c.currency,
    exchangeRate: c.exchangeRate,
    pricesIncludeTax: c.pricesIncludeTax,
    content: {
      mode: "computed",
      lines: c.lines.map((l) => ({
        name: l.name,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        unitCode: unitCodeFor(l.unit) ?? undefined,
        taxes: [
          { taxType: "vat" as const, categoryCode: "S", rate: l.taxRate },
        ],
      })),
    },
    ...over,
  });
  const make = async (input: NewDocument) =>
    (await asApp(db, orgId, (tx) => createDocument(tx, input))).id;
  const send = (documentId: string) =>
    submitDocument(
      { orgId, documentId, userId: null },
      { inOrg: (id, fn, o) => inOrg(id, fn, { ...o, base: db }) },
    );
  if (!c.creditNote) {
    await send(await make(base({})));
    return take();
  }
  const parent = await make(base({ number: `P-${number}` }));
  await send(parent);
  take();
  const credit = await make(base({ kind: "credit_note", reason: "return" }));
  await asApp(db, orgId, (tx) =>
    createDocumentLink(tx, {
      orgId,
      fromDocumentId: credit,
      toDocumentId: parent,
      type: "credits",
      amount: "1.00",
    }),
  );
  await send(credit);
  return take();
}

/** Ids differ by construction; numbers are given equal. */
function normalise(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) =>
      key === "id" || key === "credentials" ? undefined : v,
    ),
  );
}

function flatten(value: unknown, path = ""): Record<string, unknown> {
  if (value === null || typeof value !== "object") return { [path]: value };
  return Object.assign(
    {},
    ...Object.entries(value).map(([k, v]) =>
      flatten(v, path ? `${path}.${k}` : k),
    ),
  );
}

/** The paths where old and new differ, with both values. */
function differences(a: Sent, b: Sent) {
  const fa = flatten(normalise(a.input));
  const fb = flatten(normalise(b.input));
  const out: Record<string, [unknown, unknown]> = {};
  for (const k of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    if (fa[k] !== fb[k]) out[k] = [fa[k], fb[k]];
  }
  if (a.xml !== b.xml) out["xml"] = [a.xml, b.xml];
  return out;
}

interface Wanted {
  name: string;
  /** Does this rule explain the difference at `path`? */
  explains: (
    path: string,
    was: unknown,
    now: unknown,
    c: ComparisonCase,
  ) => boolean;
}

/** Every difference between the two paths, by name. A difference outside this list fails. */
const WANTED: Wanted[] = [
  {
    name: "internal input only, same XML: lines are numbered from 1, as the document stores them",
    explains: (path, was, now) =>
      /^items\.\d+\.sortOrder$/.test(path) && now === (was as number) + 1,
  },
  {
    name: "internal input only, same XML: goods carry no unit",
    explains: (path, was, now) =>
      /^items\.\d+\.unit$/.test(path) &&
      now === null &&
      (was === "item" || was === "kg"),
  },
  {
    name: "internal input only, same XML: hour and day are sent as service",
    explains: (path, was, now) =>
      /^items\.\d+\.unit$/.test(path) &&
      now === "service" &&
      (was === "hour" || was === "day"),
  },
  {
    name: "internal input only, same XML: a foreign tax ID is stored without its prefix",
    explains: (path, was, now) =>
      path.endsWith("contactVatNumber") && was === `DE${now}`,
  },
  {
    name: "the credited invoice's mark comes from core, not from the mapping's own lookup",
    explains: (path, was, now) =>
      path === "parentInvoice.externalId" && was == null && now === PARENT_MARK,
  },
  {
    name: "internal input only, same XML: a line above 0% carries its VAT category and no reason",
    explains: (path, was, now) =>
      was === undefined &&
      ((/^items\.\d+\.vatCategoryCode$/.test(path) && now === "S") ||
        (/^items\.\d+\.exemptionReasonCode$/.test(path) && now === null)),
  },
  {
    name: "VAT is added per rate, not per line (7.21 instead of 7.20)",
    explains: (path, _was, _now, c) =>
      c.name === "three lines of 10.02 at 24%" &&
      /^(invoice|creditNote)\.(taxAmount|total)$|^items\.0\.(lineTotal|taxAmount)$|^xml$/.test(
        path,
      ),
  },
];

describe("old path against submitDocument", () => {
  const used = new Set<string>();
  afterAll(() => {
    // A rule nothing needed any more is a stale promise.
    expect([...used].sort()).toEqual(WANTED.map((w) => w.name).sort());
  });

  it.each(
    CASES.map(
      (c) =>
        [`${c.creditNote ? "credit note" : "invoice"}: ${c.name}`, c] as const,
    ),
  )(
    "%s",
    async (_name, c) => {
      seq += 1;
      const number = `N-${seq}`;
      const was = await sendOld(c, number);
      const now = await sendNew(c, number);
      expect(was.xml).toContain("<InvoicesDoc");
      expect(now.xml).toContain("<InvoicesDoc");
      const unexplained: string[] = [];
      for (const [path, [a, b]] of Object.entries(differences(was, now))) {
        const rule = WANTED.find((w) => w.explains(path, a, b, c));
        if (rule) used.add(rule.name);
        else unexplained.push(path);
      }
      expect(unexplained).toEqual([]);
    },
    30_000,
  );
});
