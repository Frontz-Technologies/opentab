import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, count } from "drizzle-orm";
import { PgSelectBase } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  documentLines,
  documents,
  organisations,
} from "@opentab/db/schema";
import {
  applyTransition,
  createDocument,
  DocumentNotFoundError,
  recordPayment,
  updateDocument,
  type ContentInput,
  type HeaderChanges,
} from "@/lib/books";
import { asApp, createContact, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string; // base currency EUR
let usOrg: string; // base currency USD
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  usOrg = await createOrg(db);
  await db
    .update(organisations)
    .set({ defaultCurrency: "USD" })
    .where(eq(organisations.id, usOrg));
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const computed = (unitPrice: string, quantity = "1"): ContentInput => ({
  mode: "computed",
  lines: [{ name: "A", quantity, unitPrice, taxes: [vat24] }],
});
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];
const lineCount = async (id: string) =>
  (
    await db
      .select({ n: count() })
      .from(documentLines)
      .where(eq(documentLines.documentId, id))
  )[0].n;
const docCount = async (orgId: string) =>
  (
    await db
      .select({ n: count() })
      .from(documents)
      .where(eq(documents.orgId, orgId))
  )[0].n;

const newBill = async (over: Record<string, unknown> = {}, orgId = org) =>
  (
    await asApp(db, orgId, (tx) =>
      createDocument(tx, {
        orgId,
        kind: "bill",
        origin: "manual",
        counterpartyName: "Acme",
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: computed("100.00"),
        ...over,
      } as never),
    )
  ).id;
const newInvoice = async (over: Record<string, unknown> = {}, orgId = org) =>
  (
    await asApp(db, orgId, (tx) =>
      createDocument(tx, {
        orgId,
        kind: "invoice",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: computed("100.00"),
        ...over,
      } as never),
    )
  ).id;
const update = (
  documentId: string,
  input: {
    changes?: HeaderChanges;
    content?: ContentInput;
    seenRate?: { currencyCode: string; issueDate: string };
  },
  orgId = org,
) =>
  asApp(db, orgId, (tx) => updateDocument(tx, { orgId, documentId, ...input }));

describe("K-1 a foreign currency needs a rate", () => {
  it("create refuses it in a EUR organisation, a USD organisation takes USD as its own", async () => {
    const before = await docCount(org);
    await expect(
      newInvoice({ currencyCode: "USD", exchangeRate: undefined }),
    ).rejects.toMatchObject({ code: "exchange_rate_required" });
    expect(await docCount(org)).toBe(before);
    const own = await newInvoice(
      {
        currencyCode: "USD",
        exchangeRate: undefined,
        contactId: await createContact(db, usOrg),
      },
      usOrg,
    );
    expect((await rowOf(own)).exchangeRate).toBe("1.00000000");
  });

  it("update refuses a new foreign currency without a rate and returns to the base currency at 1", async () => {
    const id = await newInvoice();
    await expect(
      update(id, { changes: { currencyCode: "USD" } }),
    ).rejects.toMatchObject({ code: "exchange_rate_required" });
    expect((await rowOf(id)).currencyCode).toBe("EUR");
    await update(id, {
      changes: { currencyCode: "USD", exchangeRate: "0.92" },
    });
    await update(id, { changes: { currencyCode: "EUR" } });
    expect(await rowOf(id)).toMatchObject({
      currencyCode: "EUR",
      exchangeRate: "1.00000000",
    });
  });
});

describe("P-1 the organisation's own currency always has rate 1", () => {
  it("create refuses another rate and keeps 1.00000000 for rate 1", async () => {
    const before = await docCount(org);
    await expect(newInvoice({ exchangeRate: "0.9" })).rejects.toMatchObject({
      code: "exchange_rate_invalid",
    });
    await expect(
      newInvoice(
        {
          currencyCode: "USD",
          exchangeRate: "2",
          contactId: await createContact(db, usOrg),
        },
        usOrg,
      ),
    ).rejects.toMatchObject({ code: "exchange_rate_invalid" });
    expect(await docCount(org)).toBe(before);
    const one = await newInvoice({ exchangeRate: "1.00000000" });
    expect((await rowOf(one)).exchangeRate).toBe("1.00000000");
  });

  it("update checks the result whenever currency or rate is sent", async () => {
    const own = await newInvoice();
    await expect(
      update(own, { changes: { exchangeRate: "0.9" } }),
    ).rejects.toMatchObject({ code: "exchange_rate_invalid" });
    await expect(
      update(own, { changes: { currencyCode: "EUR", exchangeRate: "0.5" } }),
    ).rejects.toMatchObject({ code: "exchange_rate_invalid" });
    expect((await rowOf(own)).exchangeRate).toBe("1.00000000");
    // Rate 1 is the right one, and a foreign document may change its rate alone.
    await update(own, { changes: { exchangeRate: "1" } });
    const foreign = await newInvoice({
      currencyCode: "USD",
      exchangeRate: "0.92",
    });
    await update(foreign, { changes: { exchangeRate: "0.9" } });
    expect((await rowOf(foreign)).exchangeRate).toBe("0.90000000");
    // Back to the own currency with a stated rate other than 1 is refused too.
    await expect(
      update(foreign, {
        changes: { currencyCode: "EUR", exchangeRate: "0.9" },
      }),
    ).rejects.toMatchObject({ code: "exchange_rate_invalid" });
    expect((await rowOf(foreign)).currencyCode).toBe("USD");
  });
});

describe("P-3 a rate looked up for another currency or date is not saved", () => {
  it("refuses when the stored currency or date moved since the lookup", async () => {
    const id = await newInvoice({ currencyCode: "USD", exchangeRate: "0.92" });
    for (const seenRate of [
      { currencyCode: "GBP", issueDate: "2026-02-10" },
      { currencyCode: "USD", issueDate: "2026-01-01" },
    ]) {
      await expect(
        update(id, { changes: { exchangeRate: "0.8" }, seenRate }),
      ).rejects.toMatchObject({ code: "stale_rate" });
    }
    expect((await rowOf(id)).exchangeRate).toBe("0.92000000");
    await update(id, {
      changes: { exchangeRate: "0.8" },
      seenRate: { currencyCode: "USD", issueDate: "2026-02-10" },
    });
    expect((await rowOf(id)).exchangeRate).toBe("0.80000000");
  });
});

describe("K-3 one update: one lock, header and lines in one write", () => {
  it("a bill of 124 paid 124 becomes tax-inclusive with a 124 line", async () => {
    const id = await newBill();
    await asApp(db, org, (tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-02-11",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "124.00" }],
      }),
    );
    // Alone, the flag turns 100.00 into a gross total of 100.00: below the 124.00 paid.
    await expect(
      update(id, { changes: { pricesIncludeTax: true } }),
    ).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "124.00",
    });
    await update(id, {
      changes: { pricesIncludeTax: true },
      content: computed("124.00"),
    });
    // Gross 124.00 at 24%: VAT = 124 * 24 / 124 = 24.00, net 100.00.
    expect(await rowOf(id)).toMatchObject({
      pricesIncludeTax: true,
      lineNetTotal: "100.00",
      vatTotal: "24.00",
      payableTotal: "124.00",
      paidTotal: "124.00",
    });
  });

  it("a recorded bill changes its currency and its lines together", async () => {
    const id = await newBill({
      content: {
        mode: "recorded",
        lines: [
          {
            name: "A",
            quantity: "1",
            unitPrice: "100.00",
            netAmount: "100.00",
            taxes: [{ ...vat24, baseAmount: "100.00", amount: "24.00" }],
          },
        ],
      },
    });
    await expect(
      update(id, { changes: { currencyCode: "USD", exchangeRate: "0.92" } }),
    ).rejects.toMatchObject({ code: "recorded_amounts" });
    await update(id, {
      changes: { currencyCode: "USD", exchangeRate: "0.92" },
      content: {
        mode: "recorded",
        lines: [
          {
            name: "A",
            quantity: "1",
            unitPrice: "200.00",
            netAmount: "200.00",
            taxes: [{ ...vat24, baseAmount: "200.00", amount: "48.00" }],
          },
        ],
      },
    });
    expect(await rowOf(id)).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
      payableTotal: "248.00",
    });
  });

  it("header and lines land together; a refused result writes neither", async () => {
    const id = await newInvoice();
    await update(id, {
      changes: { notes: "Thanks", dueDate: "2026-03-10" },
      content: computed("10.00", "3"),
    });
    // 3 x 10.00 = 30.00, VAT 7.20.
    expect(await rowOf(id)).toMatchObject({
      notes: "Thanks",
      dueDate: "2026-03-10",
      payableTotal: "37.20",
    });
    const bill = await newBill();
    await asApp(db, org, (tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-02-11",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [{ documentId: bill, amount: "124.00" }],
      }),
    );
    await expect(
      update(bill, { changes: { notes: "x" }, content: computed("50.00") }),
    ).rejects.toMatchObject({ code: "total_below_committed" });
    expect(await rowOf(bill)).toMatchObject({
      notes: null,
      payableTotal: "124.00",
    });
    expect(await lineCount(bill)).toBe(1);
  });

  it("takes one FOR UPDATE for header and lines", async () => {
    const id = await newInvoice();
    const original = PgSelectBase.prototype.for;
    const spy = vi
      .spyOn(PgSelectBase.prototype, "for")
      .mockImplementation(function (
        this: unknown,
        ...args: Parameters<typeof original>
      ) {
        return original.apply(this as never, args);
      } as never);
    try {
      await update(id, { changes: { notes: "n" }, content: computed("20.00") });
      expect(spy.mock.calls.filter(([m]) => m === "update")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("another organisation's document is not found and stays as it was", async () => {
    const theirs = await newInvoice(
      { contactId: await createContact(db, usOrg), currencyCode: "USD" },
      usOrg,
    );
    await expect(
      update(theirs, { changes: { notes: "mine" } }),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect((await rowOf(theirs)).notes).toBeNull();
  });
});

describe("K-4 the rules of create hold on update", () => {
  it("a booked bill keeps a supplier and a line", async () => {
    const id = await newBill();
    await expect(
      update(id, { changes: { counterpartyName: null } }),
    ).rejects.toMatchObject({ code: "supplier_required" });
    expect((await rowOf(id)).counterpartyName).toBe("Acme");
    await expect(
      update(id, { content: { mode: "computed", lines: [] } }),
    ).rejects.toMatchObject({ code: "empty_document" });
    expect(await lineCount(id)).toBe(1);
    // A contact is a supplier too.
    await update(id, {
      changes: { counterpartyName: null, contactId: contact },
    });
    expect((await rowOf(id)).contactId).toBe(contact);
  });

  it("create refuses a booked bill without a supplier", async () => {
    const before = await docCount(org);
    await expect(
      newBill({ counterpartyName: undefined }),
    ).rejects.toMatchObject({ code: "supplier_required" });
    expect(await docCount(org)).toBe(before);
  });
});

describe("K-5 dates against the issue date", () => {
  const makeDoc = (o: {
    kind: "invoice" | "bill" | "quote";
    issueDate: string;
    dueDate?: string | null;
    validUntil?: string | null;
  }) =>
    o.kind === "bill"
      ? newBill({ issueDate: o.issueDate, dueDate: o.dueDate })
      : newInvoice({
          kind: o.kind,
          issueDate: o.issueDate,
          dueDate: o.dueDate ?? undefined,
          validUntil: o.validUntil ?? undefined,
        });
  const change = (
    id: string,
    changes: Partial<Record<string, string | null>>,
  ) => update(id, { changes: changes as HeaderChanges });

  it.each([
    {
      kind: "invoice" as const,
      issueDate: "2026-02-10",
      dueDate: "2026-02-09",
      validUntil: null,
      code: "due_before_issue",
    },
    {
      kind: "invoice" as const,
      issueDate: "2026-02-10",
      dueDate: "2026-02-10",
      validUntil: null,
      code: null,
    },
    {
      kind: "invoice" as const,
      issueDate: "2026-02-10",
      dueDate: "2026-03-10",
      validUntil: null,
      code: null,
    },
    {
      kind: "bill" as const,
      issueDate: "2026-02-10",
      dueDate: "2026-02-01",
      validUntil: null,
      code: "due_before_issue",
    },
    {
      kind: "quote" as const,
      issueDate: "2026-02-10",
      dueDate: null,
      validUntil: "2026-02-09",
      code: "valid_until_before_issue",
    },
    {
      kind: "quote" as const,
      issueDate: "2026-02-10",
      dueDate: null,
      validUntil: "2026-02-10",
      code: null,
    },
  ])(
    "create $kind issue $issueDate due $dueDate validUntil $validUntil",
    async (c) => {
      if (c.code) {
        await expect(makeDoc(c)).rejects.toMatchObject({ code: c.code });
      } else {
        const id = await makeDoc(c);
        expect(await rowOf(id)).toMatchObject({
          issueDate: c.issueDate,
          dueDate: c.dueDate,
          validUntil: c.validUntil,
        });
      }
    },
  );

  it.each([
    {
      changes: { issueDate: "2026-03-11" },
      code: "due_before_issue",
      stored: { issueDate: "2026-02-10", dueDate: "2026-03-10" },
    },
    {
      changes: { dueDate: "2026-02-09" },
      code: "due_before_issue",
      stored: { issueDate: "2026-02-10", dueDate: "2026-03-10" },
    },
    {
      changes: { issueDate: "2026-03-11", dueDate: "2026-04-01" },
      code: null,
      stored: { issueDate: "2026-03-11", dueDate: "2026-04-01" },
    },
    {
      changes: { dueDate: null },
      code: null,
      stored: { issueDate: "2026-02-10", dueDate: null },
    },
  ])("update $changes", async (c) => {
    const id = await makeDoc({
      kind: "invoice",
      issueDate: "2026-02-10",
      dueDate: "2026-03-10",
    });
    if (c.code) {
      await expect(change(id, c.changes)).rejects.toMatchObject({
        code: c.code,
      });
    } else {
      await change(id, c.changes);
    }
    expect(await rowOf(id)).toMatchObject(c.stored);
  });
});

describe("K-6 issuing freezes the counterparty", () => {
  const person = async (orgId: string, name: string) => {
    const [c] = await db
      .insert(contacts)
      .values({
        orgId,
        displayName: name,
        countryCode: "GR",
        addressLine1: "1 Main St",
        city: "Athens",
        postalCode: "10431",
      })
      .returning();
    await db.insert(contactIdentifiers).values({
      orgId,
      contactId: c.id,
      scheme: "vat",
      value: "123456789",
      countryCode: "GR",
    });
    return c.id;
  };
  const frozen = {
    counterpartyName: "Acme Ltd",
    counterpartyTaxId: "123456789",
    counterpartyCountry: "GR",
    counterpartyDetails: {
      addressLine1: "1 Main St",
      city: "Athens",
      postalCode: "10431",
    },
  };

  it("a draft follows the contact, an issued invoice keeps what it was issued with", async () => {
    const c = await person(org, "Acme Ltd");
    const id = await newInvoice({ contactId: c });
    expect(await rowOf(id)).toMatchObject({
      counterpartyName: null,
      counterpartyTaxId: null,
    });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    expect(await rowOf(id)).toMatchObject(frozen);
    await db
      .update(contacts)
      .set({ displayName: "Renamed", city: "Patras" })
      .where(eq(contacts.id, c));
    expect(await rowOf(id)).toMatchObject(frozen);
  });

  it("a document created as issued is frozen too, and what the caller stated is kept", async () => {
    const c = await person(org, "Acme Ltd");
    const id = await newInvoice({
      contactId: c,
      status: "issued",
      origin: "import",
      counterpartyName: "Stated Name",
    });
    expect(await rowOf(id)).toMatchObject({
      ...frozen,
      counterpartyName: "Stated Name",
    });
  });

  it("P-6 sending a quote freezes its counterparty like issuing an invoice", async () => {
    const c = await person(org, "Acme Ltd");
    const id = await newInvoice({
      kind: "quote",
      contactId: c,
      validUntil: "2026-03-10",
    });
    expect(await rowOf(id)).toMatchObject({ counterpartyName: null });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "send" }),
    );
    await db
      .update(contacts)
      .set({ displayName: "Renamed", city: "Patras" })
      .where(eq(contacts.id, c));
    expect(await rowOf(id)).toMatchObject(frozen);
  });

  it("PP sending an issued invoice again changes neither its issue time nor the frozen data", async () => {
    const c = await person(org, "Acme Ltd");
    const id = await newInvoice({ contactId: c });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    const issued = await rowOf(id);
    expect(issued.issuedAt).toBeInstanceOf(Date);
    await db
      .update(contacts)
      .set({ displayName: "Renamed", city: "Patras" })
      .where(eq(contacts.id, c));
    await asApp(db, org, (tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "send",
        now: new Date("2027-01-01T00:00:00Z"),
      }),
    );
    const sent = await rowOf(id);
    expect(sent.issuedAt).toEqual(issued.issuedAt);
    expect(sent).toMatchObject({
      counterpartyName: "Acme Ltd",
      number: issued.number,
      seriesId: issued.seriesId,
    });
  });

  it("PP a draft of another issuer cannot be issued here, so it gets no number or frozen data", async () => {
    const c = await person(org, "Acme Ltd");
    const id = await newInvoice({ contactId: c, issuer: "external" });
    await expect(
      asApp(db, org, (tx) =>
        applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
      ),
    ).rejects.toMatchObject({ name: "InvalidTransitionError" });
    expect(await rowOf(id)).toMatchObject({
      status: "draft",
      number: null,
      issuedAt: null,
      counterpartyName: null,
    });
  });

  it("an organisation's other contact never reaches the document", async () => {
    const mine = await person(org, "Acme Ltd");
    const theirs = await person(usOrg, "Other Org Client");
    const id = await newInvoice({ contactId: mine });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    expect((await rowOf(id)).counterpartyName).toBe("Acme Ltd");
    expect(theirs).not.toBe(mine);
  });
});

describe("AA-6 the number and the notes of an update", () => {
  it("a bill's number changes, a sale's never does, in each organisation apart", async () => {
    const bill = await newBill({ number: "SUP-1" });
    await update(bill, { changes: { number: "SUP-2" } });
    expect((await rowOf(bill)).number).toBe("SUP-2");
    const invoice = await newInvoice();
    await expect(
      update(invoice, { changes: { number: "A-1" } }),
    ).rejects.toMatchObject({ code: "number_locked" });
    expect((await rowOf(invoice)).number).toBeNull();
    // Another organisation's bill is not found, whatever is sent.
    await expect(
      update(bill, { changes: { number: "X" } }, usOrg),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect((await rowOf(bill)).number).toBe("SUP-2");
  });

  it("a stored note over 4,000 characters stays, a changed or new one that long is refused", async () => {
    const long = "n".repeat(4500);
    const id = await newBill({ notes: long });
    await update(id, { changes: { notes: long, terms: "t" } });
    expect((await rowOf(id)).notes).toBe(long);
    for (const field of ["notes", "terms", "internalNotes", "reasonNote"]) {
      await expect(
        update(id, { changes: { [field]: "m".repeat(4001) } }),
      ).rejects.toMatchObject({ code: "text_too_long" });
    }
    const after = await rowOf(id);
    expect([after.notes, after.terms]).toEqual([long, "t"]);
  });
});
