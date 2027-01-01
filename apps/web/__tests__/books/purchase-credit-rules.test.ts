import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documentLinks, documents } from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentLink,
  linkAmount,
  updateDocument,
  voidBill,
} from "@/lib/books";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const run = <T>(fn: (tx: Parameters<typeof voidBill>[0]) => Promise<T>) =>
  asApp(db, org, fn);
const link = (from: string, to: string, amount: string) =>
  run((tx) =>
    createDocumentLink(tx, {
      orgId: org,
      fromDocumentId: from,
      toDocumentId: to,
      type: "credits",
      amount,
    }),
  );
const SYNCED = { origin: "integration", integration: "mydata" };
const bill = (over: Parameters<typeof createDocument>[3] = {}) =>
  createDocument(db, org, "bill", { payable: "124.00", ...over });
const credit = (over: Parameters<typeof createDocument>[3] = {}) =>
  createDocument(db, org, "supplier_credit", { payable: "200.00", ...over });
const linksFrom = (id: string) =>
  db.select().from(documentLinks).where(eq(documentLinks.fromDocumentId, id));
const rowOf = async (id: string) =>
  (
    await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, org), eq(documents.id, id)))
  )[0];
const supplier = async (displayName: string) =>
  (
    await db
      .insert(contacts)
      .values({ orgId: org, displayName })
      .returning({ id: contacts.id })
  )[0].id;

describe("D5: a typed supplier credit is held to its bill", () => {
  it("B13: refuses more than the bill can take and names it", async () => {
    const b = await bill();
    const c = await credit();
    await expect(link(c, b, "200.00")).rejects.toMatchObject({
      code: "over_credit",
      remaining: "124.00",
    });
    expect(await linksFrom(c)).toHaveLength(0);
  });

  it("has no tolerance", async () => {
    const b = await bill();
    const c = await credit();
    await expect(link(c, b, "124.01")).rejects.toMatchObject({
      code: "over_credit",
    });
    await expect(link(c, b, "124.00")).resolves.toMatchObject({
      amount: "124.00",
    });
  });

  it("keeps the tolerance and no-amount link for a credit from a source", async () => {
    const b = await bill();
    const c = await credit(SYNCED);
    await expect(link(c, b, "200.00")).resolves.toMatchObject({ amount: null });
  });

  it("holds a saved new total to the bill too", async () => {
    const b = await bill();
    const c = await credit({ payable: "124.00" });
    await link(c, b, "124.00");
    await expect(
      run((tx) =>
        updateDocument(tx, {
          orgId: org,
          documentId: c,
          changes: {},
          content: {
            mode: "computed",
            lines: [
              { name: "x", quantity: "1", unitPrice: "124.01", taxes: [] },
            ],
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "over_credit", remaining: "124.00" });
  });

  it("B41: refuses a bill of another supplier, by contact, tax ID or name", async () => {
    const acme = await supplier("Acme");
    const other = await supplier("Other");
    const cases: [
      Parameters<typeof createDocument>[3],
      Parameters<typeof createDocument>[3],
    ][] = [
      [{ contactId: acme }, { contactId: other }],
      [
        { contactId: null, counterpartyTaxId: "111111111" },
        { contactId: null, counterpartyTaxId: "222222222" },
      ],
      [{ contactId: acme }, { contactId: null, counterpartyName: "Other" }],
    ];
    for (const [ofBill, ofCredit] of cases) {
      const b = await bill(ofBill);
      const c = await credit(ofCredit);
      await expect(link(c, b, "10.00")).rejects.toMatchObject({
        code: "contact_mismatch",
      });
    }
  });

  it("takes the bill of the same supplier named in another way", async () => {
    const acme = await supplier("Acme Ltd");
    const b = await bill({ contactId: acme });
    const c = await credit({
      contactId: null,
      counterpartyName: " acme ltd ",
    });
    await expect(link(c, b, "10.00")).resolves.toBeDefined();
  });
});

describe("D25: a credited bill is not voided", () => {
  it("B36: refuses, names the supplier credit, and goes once it is void", async () => {
    const b = await bill();
    const c = await credit({ payable: "62.00" });
    await link(c, b, "62.00");
    const voiding = () =>
      run((tx) =>
        voidBill(tx, { orgId: org, documentId: b, withPayment: true }),
      );
    await expect(voiding()).rejects.toMatchObject({
      action: "void",
      allowed: expect.arrayContaining(["void_supplier_credit"]),
    });
    await run((tx) =>
      applyTransition(tx, { orgId: org, documentId: c, action: "void" }),
    );
    await expect(voiding()).resolves.toMatchObject({ status: "void" });
  });
});

describe("D29: a voided import of a purchase can be imported again", () => {
  const voided = async (
    kind: "bill" | "supplier_credit",
    origin: string,
    reason?: string,
  ) => {
    const id = await createDocument(db, org, kind, {
      origin,
      ...(origin === "integration" && { integration: "mydata" }),
      importIdempotencyKey: `k-${Math.random()}`,
    });
    await run((tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "void",
        voidReason: reason,
      }),
    );
    return (await rowOf(id)).importIdempotencyKey;
  };

  it("clears the key of an imported bill and supplier credit", async () => {
    expect(await voided("bill", "import")).toBeNull();
    expect(await voided("supplier_credit", "import")).toBeNull();
  });

  it("keeps it for a duplicate, a mail copy and a synced bill", async () => {
    expect(await voided("bill", "import", "duplicate")).not.toBeNull();
    expect(await voided("bill", "mailbox")).not.toBeNull();
    expect(await voided("bill", "integration")).not.toBeNull();
  });
});

describe("linkAmount", () => {
  it("is the smaller of the credit and what the invoice can still take", () => {
    expect(linkAmount("200.00", "124.00", "0.00")).toBe("124.00");
    expect(linkAmount("62.00", "124.00", "0.00")).toBe("62.00");
    expect(linkAmount("62.00", "124.00", "124.00")).toBeNull();
  });
});
