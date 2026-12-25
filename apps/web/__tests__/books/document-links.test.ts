import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PgSelectBase } from "drizzle-orm/pg-core";
import { vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks } from "@opentab/db/schema";
import {
  createDocumentLink,
  createDocumentLinks,
  DocumentNotFoundError,
  InvalidLinkError,
  PeriodClosedError,
  type LinkType,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createDocument,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const link = (
  orgId: string,
  from: string,
  to: string,
  type: LinkType,
  amount?: string,
) =>
  asApp(db, orgId, (tx) =>
    createDocumentLink(tx, {
      orgId,
      fromDocumentId: from,
      toDocumentId: to,
      type,
      amount,
    }),
  );

const rowsFor = (id: string) =>
  db.select().from(documentLinks).where(eq(documentLinks.fromDocumentId, id));

describe("createDocumentLink", () => {
  it("credits part of a credit note to an invoice", async () => {
    const credit = await createDocument(db, orgA, "credit_note");
    const invoice = await createDocument(db, orgA, "invoice");
    await link(orgA, credit, invoice, "credits", "40.00");
    const rows = await rowsFor(credit);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe("40.00");
  });

  it("replaces the amount when the same pair is linked again", async () => {
    const credit = await createDocument(db, orgA, "credit_note");
    const invoice = await createDocument(db, orgA, "invoice");
    await link(orgA, credit, invoice, "credits", "70.00");
    await link(orgA, credit, invoice, "credits", "90.00");
    const rows = await rowsFor(credit);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe("90.00");
  });

  it.each([
    ["invoice", "credit_note", "credits"],
    ["credit_note", "bill", "credits"],
    ["invoice", "quote", "credits"],
    ["credit_note", "invoice", "converted_from"],
  ] as const)("refuses %s -> %s %s", async (fromKind, toKind, type) => {
    const from = await createDocument(db, orgA, fromKind);
    const to = await createDocument(db, orgA, toKind);
    await expect(link(orgA, from, to, type)).rejects.toBeInstanceOf(
      InvalidLinkError,
    );
  });

  it("links an invoice to a quote without an amount", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const quote = await createDocument(db, orgA, "quote");
    await link(orgA, invoice, quote, "converted_from");
    expect((await rowsFor(invoice))[0].amount).toBeNull();
  });

  it("refuses an amount where it does not belong", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const quote = await createDocument(db, orgA, "quote");
    const debit = await createDocument(db, orgA, "debit_note");
    const credit = await createDocument(db, orgA, "credit_note");
    await expect(
      link(orgA, invoice, quote, "converted_from", "40.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
    await expect(
      link(orgA, debit, invoice, "debits", "40.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
    await expect(
      link(orgA, credit, invoice, "credits", "0.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
  });

  it("splits one credit note over two invoices without over-crediting", async () => {
    const credit = await createDocument(db, orgA, "credit_note");
    const first = await createDocument(db, orgA, "invoice");
    const second = await createDocument(db, orgA, "invoice");
    await link(orgA, credit, first, "credits", "70.00");
    await expect(
      link(orgA, credit, second, "credits", "40.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
    await link(orgA, credit, second, "credits", "30.00");
    expect((await rowsFor(credit)).map((r) => r.amount).sort()).toEqual([
      "30.00",
      "70.00",
    ]);
  });

  it("does not credit one invoice past its total", async () => {
    const first = await createDocument(db, orgA, "credit_note");
    const second = await createDocument(db, orgA, "credit_note");
    const invoice = await createDocument(db, orgA, "invoice");
    await link(orgA, first, invoice, "credits", "60.00");
    await expect(
      link(orgA, second, invoice, "credits", "50.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
    await link(orgA, second, invoice, "credits", "40.00");
    expect((await rowsFor(second))[0].amount).toBe("40.00");
  });

  it("refuses a credit in another currency", async () => {
    const credit = await createDocument(db, orgA, "credit_note", {
      currencyCode: "USD",
    });
    const invoice = await createDocument(db, orgA, "invoice");
    await expect(
      link(orgA, credit, invoice, "credits", "40.00"),
    ).rejects.toBeInstanceOf(InvalidLinkError);
  });

  it("does not see another organisation's documents, or an unknown one", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const quote = await createDocument(db, orgA, "quote");
    await expect(
      link(orgB, invoice, quote, "converted_from"),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(
      link(
        orgA,
        invoice,
        "00000000-0000-4000-8000-000000000001",
        "converted_from",
      ),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
  });
});

describe("R-8: the target of a credit is issued or booked", () => {
  it.each([
    [
      "draft invoice",
      "invoice",
      { status: "draft", number: null },
      "target_state",
    ],
    ["void invoice", "invoice", { status: "void" }, "void_document"],
    [
      "draft debit note",
      "debit_note",
      { status: "draft", number: null },
      "target_state",
    ],
  ] as const)(
    "refuses a credit link to a %s, with or without an amount",
    async (_n, kind, over, code) => {
      const credit = await createDocument(db, orgA, "credit_note");
      const target = await createDocument(db, orgA, kind, over);
      await expect(
        link(orgA, credit, target, "credits", "40.00"),
      ).rejects.toMatchObject({ constructor: InvalidLinkError, code });
      await expect(link(orgA, credit, target, "credits")).rejects.toMatchObject(
        { constructor: InvalidLinkError, code },
      );
      expect(await rowsFor(credit)).toHaveLength(0);
    },
  );

  it("links a bill target when booked, and refuses it when void", async () => {
    const credit = await createDocument(db, orgA, "supplier_credit");
    const bill = await createDocument(db, orgA, "bill");
    await link(orgA, credit, bill, "credits", "40.00");
    const voided = await createDocument(db, orgA, "bill", { status: "void" });
    await expect(
      link(orgA, credit, voided, "credits", "10.00"),
    ).rejects.toMatchObject({ code: "void_document" });
  });
});

describe.skip("R-9: all links of a credit in one call, one lock statement", () => {
  const manyLinks = (from: string, to: [string, string][]) =>
    asApp(db, orgA, (tx) =>
      createDocumentLinks(tx, {
        orgId: orgA,
        fromDocumentId: from,
        links: to.map(([toDocumentId, amount]) => ({
          toDocumentId,
          type: "credits" as const,
          amount,
        })),
      }),
    );

  it("stores every link, each checked against the ones before it", async () => {
    const credit = await createDocument(db, orgA, "credit_note");
    const a = await createDocument(db, orgA, "invoice");
    const b = await createDocument(db, orgA, "invoice");
    await manyLinks(credit, [
      [a, "70.00"],
      [b, "30.00"],
    ]);
    expect((await rowsFor(credit)).map((r) => r.amount).sort()).toEqual([
      "30.00",
      "70.00",
    ]);
    const other = await createDocument(db, orgA, "credit_note");
    await expect(
      manyLinks(other, [
        [a, "20.00"],
        [b, "90.00"],
      ]),
    ).rejects.toMatchObject({ code: "over_credit" });
  });

  it("locks the credit and all its targets in one FOR UPDATE statement", async () => {
    const credit = await createDocument(db, orgA, "credit_note");
    const a = await createDocument(db, orgA, "invoice");
    const b = await createDocument(db, orgA, "invoice");
    const c = await createDocument(db, orgA, "invoice");
    await manyLinks(credit, [[a, "10.00"]]);
    const spy = vi.spyOn(PgSelectBase.prototype, "for");
    try {
      await manyLinks(credit, [
        [b, "10.00"],
        [c, "10.00"],
      ]);
      const locks = spy.mock.calls.filter(([mode]) => mode === "update");
      expect(locks).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe.skip("R-9: debits take the same single lock", () => {
  it("locks a debit note and its invoices in one FOR UPDATE statement", async () => {
    const debit = await createDocument(db, orgA, "debit_note");
    const a = await createDocument(db, orgA, "invoice");
    const b = await createDocument(db, orgA, "invoice");
    const spy = vi.spyOn(PgSelectBase.prototype, "for");
    try {
      await asApp(db, orgA, (tx) =>
        createDocumentLinks(tx, {
          orgId: orgA,
          fromDocumentId: debit,
          links: [
            { toDocumentId: b, type: "debits" },
            { toDocumentId: a, type: "debits" },
          ],
        }),
      );
      expect(spy.mock.calls.filter(([m]) => m === "update")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
    expect(await rowsFor(debit)).toHaveLength(2);
  });
});

describe("createDocumentLink in a closed period", () => {
  let org: string;
  beforeAll(async () => {
    org = await createOrg(db);
    await closePeriod(db, org, "2026-01-01", "2026-03-31");
  });

  it("refuses a link when the linking document is inside the period", async () => {
    const invoice = await createDocument(db, org, "invoice", {
      issueDate: "2026-03-31",
    });
    const quote = await createDocument(db, org, "quote", {
      issueDate: "2026-04-01",
    });
    await expect(
      link(org, invoice, quote, "converted_from"),
    ).rejects.toBeInstanceOf(PeriodClosedError);
  });

  it("U-5: links a draft inside the period, drafts are free", async () => {
    const invoice = await createDocument(db, org, "invoice", {
      issueDate: "2026-04-01",
    });
    const draft = await createDocument(db, org, "credit_note", {
      status: "draft",
      number: null,
      issueDate: "2026-03-31",
    });
    await link(org, draft, invoice, "credits", "40.00");
    expect(await rowsFor(draft)).toHaveLength(1);
  });

  it("allows a credit note of an open date on an invoice of a closed year", async () => {
    const invoice = await createDocument(db, org, "invoice", {
      issueDate: "2026-03-31",
    });
    const credit = await createDocument(db, org, "credit_note", {
      issueDate: "2026-04-05",
    });
    await link(org, credit, invoice, "credits", "40.00");
    expect(await rowsFor(credit)).toHaveLength(1);
  });

  it("links documents dated after the period", async () => {
    const invoice = await createDocument(db, org, "invoice", {
      issueDate: "2026-04-01",
    });
    const quote = await createDocument(db, org, "quote", {
      issueDate: "2026-04-01",
    });
    await link(org, invoice, quote, "converted_from");
    expect(await rowsFor(invoice)).toHaveLength(1);
  });
});
