import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, organisations } from "@opentab/db/schema";
import {
  applyTransition,
  createDocument,
  createDocumentOnce,
  recordPayment,
  restoreDocument,
  softDeleteDocument,
  updateDocument,
  versionOf,
  voidPayment,
  type ContentInput,
} from "@/lib/books";
import { asApp, createContact, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, org));
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

const content = (price = "100.00"): ContentInput => ({
  mode: "computed",
  lines: [
    {
      name: "A",
      quantity: "1",
      unitPrice: price,
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];
const newDoc = (over: Record<string, unknown> = {}, orgId = org) =>
  asApp(db, orgId, (tx) =>
    createDocumentOnce(tx, {
      orgId,
      kind: "invoice",
      origin: "manual",
      contactId: contact,
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      content: content(),
      importIdempotencyKey: `k-${Math.random()}`,
      ...over,
    } as never),
  );
const update = (documentId: string, input: object, orgId = org) =>
  asApp(db, orgId, (tx) => updateDocument(tx, { orgId, documentId, ...input }));
/** Puts the stored version an hour ahead of the clock: only a helper that reads it can move past it. */
async function pushAhead(id: string): Promise<Date> {
  const ahead = new Date(Date.now() + 3_600_000);
  await db
    .update(documents)
    .set({ updatedAt: ahead })
    .where(eq(documents.id, id));
  return ahead;
}

describe("version", () => {
  it("a stale version is refused as changed_elsewhere, the current one passes and moves the version", async () => {
    const { id } = await newDoc();
    const seen = versionOf((await rowOf(id)).updatedAt);
    await update(id, { changes: { notes: "first" }, version: seen });
    const now = versionOf((await rowOf(id)).updatedAt);
    expect(now).not.toBe(seen);
    await expect(
      update(id, { changes: { notes: "second" }, version: seen }),
    ).rejects.toMatchObject({ code: "changed_elsewhere" });
    expect((await rowOf(id)).notes).toBe("first");
    await update(id, { changes: { notes: "third" }, version: now });
    expect((await rowOf(id)).notes).toBe("third");
  });

  it("no version means no check", async () => {
    const { id } = await newDoc();
    await update(id, { changes: { notes: "a" } });
    await update(id, { changes: { notes: "b" } });
    expect((await rowOf(id)).notes).toBe("b");
  });

  it("a version of another document's moment does not fit; an unreadable one is refused", async () => {
    const { id } = await newDoc();
    for (const version of ["0", "abc", ""]) {
      await expect(
        update(id, { changes: { notes: "x" }, version }),
      ).rejects.toMatchObject({ code: "changed_elsewhere" });
    }
    expect((await rowOf(id)).notes).toBeNull();
  });
});

describe("every write moves updatedAt forward", () => {
  const expectMoved = async (id: string, ahead: Date) =>
    expect((await rowOf(id)).updatedAt.getTime()).toBeGreaterThan(
      ahead.getTime(),
    );

  it("update (header and lines), issue, void, delete and restore", async () => {
    const { id } = await newDoc();
    let ahead = await pushAhead(id);
    await update(id, { changes: { notes: "n" } });
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await update(id, { content: content("50.00") });
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await asApp(db, org, (tx) =>
      softDeleteDocument(tx, { orgId: org, documentId: id }),
    );
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await asApp(db, org, (tx) =>
      restoreDocument(tx, { orgId: org, documentId: id }),
    );
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await asApp(db, org, (tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "issue",
        now: new Date("2026-02-10T00:00:00Z"),
      }),
    );
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await asApp(db, org, (tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: id,
        action: "void",
        now: new Date("2026-02-10T00:00:00Z"),
      }),
    );
    await expectMoved(id, ahead);
  });

  it("a payment and its void", async () => {
    const { id } = await newDoc({ status: undefined });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    let ahead = await pushAhead(id);
    const { paymentId } = await asApp(db, org, (tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "in",
        paidOn: "2026-02-11",
        amount: "10.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "10.00" }],
      }),
    );
    await expectMoved(id, ahead);
    ahead = await pushAhead(id);
    await asApp(db, org, (tx) => voidPayment(tx, { orgId: org, paymentId }));
    await expectMoved(id, ahead);
  });
});

describe("createDocumentOnce", () => {
  it("the same key gives the stored document, once", async () => {
    const key = "form:11111111-1111-4111-8111-111111111111";
    const a = await newDoc({ importIdempotencyKey: key });
    const b = await newDoc({
      importIdempotencyKey: key,
      content: content("999.00"),
    });
    expect(a.created).toBe(true);
    expect(b).toMatchObject({ created: false, id: a.id, number: a.number });
    expect(b.totals).toEqual(a.totals);
    // A repeat is answered from the stored row before anything is checked again.
    const c = await newDoc({ importIdempotencyKey: key, currencyCode: "ZZZ" });
    expect(c).toMatchObject({ created: false, id: a.id });
    const rows = await db
      .select()
      .from(documents)
      .where(eq(documents.importIdempotencyKey, key));
    expect(rows).toHaveLength(1);
  });

  it("the same key in another organisation is another document", async () => {
    const key = "form:22222222-2222-4222-8222-222222222222";
    const a = await newDoc({ importIdempotencyKey: key });
    const b = await newDoc(
      { importIdempotencyKey: key, contactId: await createContact(db, other) },
      other,
    );
    expect(b.created).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it("another conflict is thrown, and leaves no row", async () => {
    await newDoc({ number: "DUP-1" });
    const key = "form:33333333-3333-4333-8333-333333333333";
    await expect(
      newDoc({ number: "DUP-1", importIdempotencyKey: key }),
    ).rejects.toMatchObject({ code: "duplicate" });
    const rows = await db
      .select()
      .from(documents)
      .where(eq(documents.importIdempotencyKey, key));
    expect(rows).toHaveLength(0);
  });
});

describe("canonical counterparty", () => {
  it("create and update store the bare number with its country; unreadable text stays", async () => {
    const { id } = await newDoc({
      kind: "bill",
      contactId: undefined,
      counterpartyName: "Acme",
      counterpartyTaxId: "DE 811111111",
    });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "811111111",
      counterpartyCountry: "DE",
    });
    await update(id, { changes: { counterpartyTaxId: "EL 123456783" } });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "123456783",
      counterpartyCountry: "GR",
    });
    await update(id, { changes: { counterpartyTaxId: "n/a ?!" } });
    expect((await rowOf(id)).counterpartyTaxId).toBe("n/a ?!");
  });

  it("an update that leaves the tax ID alone changes neither it nor the country", async () => {
    const { id } = await newDoc({
      kind: "bill",
      contactId: undefined,
      counterpartyName: "Acme",
      counterpartyTaxId: "FR 12345678901",
    });
    await update(id, { changes: { notes: "x" } });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "12345678901",
      counterpartyCountry: "FR",
    });
  });
});

it("createDocument still creates without a key", async () => {
  const made = await asApp(db, org, (tx) =>
    createDocument(tx, {
      orgId: org,
      kind: "invoice",
      origin: "manual",
      contactId: contact,
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      content: content(),
    }),
  );
  expect(made.id).toEqual(expect.any(String));
});
