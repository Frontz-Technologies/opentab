import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documentLinks, documents } from "@opentab/db/schema";
import {
  createDocumentLink,
  createSale,
  defaultDueDate,
  DocumentNotFoundError,
  InvalidLinkError,
  InvalidTransitionError,
  setCreditLinks,
} from "@/lib/books";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const draftCredit = (payable = "100.00", over = {}) =>
  createDocument(db, org, "credit_note", {
    status: "draft",
    number: null,
    payable,
    ...over,
  });
const linksOf = (id: string) =>
  db
    .select()
    .from(documentLinks)
    .where(eq(documentLinks.fromDocumentId, id))
    .then((rows) =>
      rows.map((r) => [r.toDocumentId, r.amount] as const).sort(),
    );
const set = (
  creditId: string,
  links: { toDocumentId: string; amount?: string | null }[],
) =>
  asApp(db, org, (tx) => setCreditLinks(tx, { orgId: org, creditId, links }));
const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof InvalidLinkError ? e.code : String(e)),
  );

describe("a credit issued by OpenTab credits only OpenTab's own invoice of its client", () => {
  it("refuses an invoice issued elsewhere with external_target", async () => {
    const credit = await draftCredit();
    const external = await createDocument(db, org, "invoice", {
      issuer: "external",
    });
    expect(
      await code(
        asApp(db, org, (tx) =>
          createDocumentLink(tx, {
            orgId: org,
            fromDocumentId: credit,
            toDocumentId: external,
            type: "credits",
            amount: "10.00",
          }),
        ),
      ),
    ).toBe("external_target");
  });

  it("refuses another client's invoice with contact_mismatch, in a link and in a set", async () => {
    const credit = await draftCredit();
    const [stranger] = await db
      .insert(contacts)
      .values({ orgId: org, displayName: "Stranger" })
      .returning();
    const theirs = await createDocument(db, org, "invoice", {
      contactId: stranger.id,
    });
    expect(await code(set(credit, [{ toDocumentId: theirs }]))).toBe(
      "contact_mismatch",
    );
    expect(await linksOf(credit)).toEqual([]);
  });
});

describe("setCreditLinks", () => {
  it("one link without an amount takes the credit's whole payable total", async () => {
    const credit = await draftCredit("100.00");
    const inv = await createDocument(db, org, "invoice");
    await set(credit, [{ toDocumentId: inv }]);
    expect(await linksOf(credit)).toEqual([[inv, "100.00"]]);
  });

  it("several links need an amount each", async () => {
    const credit = await draftCredit();
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    expect(
      await code(
        set(credit, [
          { toDocumentId: a, amount: "60.00" },
          { toDocumentId: b },
        ]),
      ),
    ).toBe("amount_required");
    expect(await linksOf(credit)).toEqual([]);
  });

  it("replaces the whole set: a link not listed is removed, the sum may stay below the total", async () => {
    const credit = await draftCredit("100.00");
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    const c = await createDocument(db, org, "invoice");
    await set(credit, [
      { toDocumentId: a, amount: "60.00" },
      { toDocumentId: b, amount: "40.00" },
    ]);
    await set(credit, [
      { toDocumentId: b, amount: "30.00" },
      { toDocumentId: c, amount: "20.00" },
    ]);
    expect(await linksOf(credit)).toEqual(
      [
        [b, "30.00"],
        [c, "20.00"],
      ].sort() as never,
    );
    await set(credit, []);
    expect(await linksOf(credit)).toEqual([]);
  });

  it("a refused set keeps the old links (the failing call is one transaction)", async () => {
    const credit = await draftCredit("100.00");
    const a = await createDocument(db, org, "invoice");
    await set(credit, [{ toDocumentId: a }]);
    const small = await createDocument(db, org, "invoice", {
      payable: "10.00",
    });
    await expect(
      set(credit, [{ toDocumentId: small, amount: "50.00" }]),
    ).rejects.toMatchObject({ code: "over_credit", remaining: "10.00" });
    expect(await linksOf(credit)).toEqual([[a, "100.00"]]);
  });

  it("moves the credit's version forward", async () => {
    const credit = await draftCredit();
    const a = await createDocument(db, org, "invoice");
    const [before] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, credit));
    await set(credit, [{ toDocumentId: a }]);
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, credit));
    expect(after.updatedAt.getTime()).toBeGreaterThan(
      before.updatedAt.getTime(),
    );
  });

  it("refuses an issued credit, an invoice as the credit, a document twice and another organisation's invoice", async () => {
    const a = await createDocument(db, org, "invoice");
    const issued = await createDocument(db, org, "credit_note");
    await expect(set(issued, [{ toDocumentId: a }])).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
    expect(await code(set(a, []))).not.toBe("ok");
    const credit = await draftCredit();
    expect(
      await code(
        set(credit, [
          { toDocumentId: a, amount: "1.00" },
          { toDocumentId: a, amount: "2.00" },
        ]),
      ),
    ).toBe("pair");
    const foreign = await createDocument(db, other, "invoice");
    await expect(
      set(credit, [{ toDocumentId: foreign }]),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await linksOf(credit)).toEqual([]);
  });
});

describe("createSale", () => {
  const content = {
    mode: "computed" as const,
    lines: [{ name: "Back", quantity: "1", unitPrice: "100.00", taxes: [] }],
  };
  const credit = (contactId: string) => ({
    orgId: org,
    kind: "credit_note" as const,
    origin: "manual" as const,
    contactId,
    reason: "return",
    issueDate: "2026-02-10",
    currencyCode: "EUR",
    exchangeRate: "1",
    content,
  });
  const total = () =>
    db
      .select()
      .from(documents)
      .then((r) => r.length);

  it("creates, links and issues in this order; a failing link leaves no document and no number", async () => {
    const inv = await createDocument(db, org, "invoice");
    const [{ contactId }] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, inv));
    const before = await total();
    const made = await asApp(db, org, (tx) =>
      createSale(tx, {
        document: credit(contactId!),
        credits: [{ toDocumentId: inv }],
        issue: true,
      }),
    );
    expect(made.number).toEqual(expect.any(String));
    expect(await total()).toBe(before + 1);
    expect(await linksOf(made.id)).toEqual([[inv, "100.00"]]);
    const [row] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, made.id));
    expect(row.status).toBe("issued");

    const small = await createDocument(db, org, "invoice", {
      payable: "10.00",
    });
    const count = await total();
    await expect(
      asApp(db, org, (tx) =>
        createSale(tx, {
          document: credit(contactId!),
          credits: [{ toDocumentId: small }],
          issue: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "over_credit" });
    expect(await total()).toBe(count);
  });
});

describe("defaultDueDate", () => {
  const input = (over: object = {}) => ({
    orgId: org,
    kind: "invoice" as const,
    origin: "manual",
    issuer: "opentab",
    issueDate: "2026-01-31",
    ...over,
  });
  it("only a manual invoice or debit note of OpenTab with a stated-nothing due date takes the contact's terms", async () => {
    const [net30] = await db
      .insert(contacts)
      .values({ orgId: org, displayName: "N30", defaultPaymentTerms: 30 })
      .returning();
    const run = (over: object) =>
      asApp(db, org, (tx) =>
        defaultDueDate(tx, input({ contactId: net30.id, ...over })),
      );
    expect(await run({})).toBe("2026-03-02");
    expect(await run({ kind: "debit_note" })).toBe("2026-03-02");
    expect(await run({ dueDate: null })).toBeNull();
    expect(await run({ dueDate: "2026-02-01" })).toBe("2026-02-01");
    for (const over of [
      { kind: "bill" },
      { kind: "credit_note" },
      { kind: "proforma" },
      { origin: "import" },
      { issuer: "external" },
      { contactId: null },
    ]) {
      expect(await run(over), JSON.stringify(over)).toBeUndefined();
    }
  });
});
