import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents } from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentLinks,
  createDocumentOnce,
  InvalidTransitionError,
  softDeleteDocument,
  type ContentInput,
} from "@/lib/books";
import { asApp, createContact, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

const newKey = () => `import:${randomUUID()}`;
const newNumber = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

const recorded = (): ContentInput => ({
  mode: "recorded",
  lines: [
    {
      name: "A",
      quantity: "1",
      unitPrice: "100.00",
      netAmount: "100.00",
      taxes: [],
    },
  ],
});

const base = (over: Record<string, unknown> = {}) => ({
  orgId: org,
  kind: "invoice",
  origin: "import",
  issuer: "external",
  status: "issued",
  contactId: contact,
  issueDate: "2026-02-10",
  currencyCode: "EUR",
  exchangeRate: "1",
  content: recorded(),
  ...over,
});

const createOnce = (input: object) =>
  asApp(db, org, (tx) => createDocumentOnce(tx, input as never));

const act = (documentId: string, action: string) =>
  asApp(db, org, (tx) =>
    applyTransition(tx, { orgId: org, documentId, action }),
  );

const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

/** An imported invoice with a key and a number, issued. */
const importedInvoice = async (over: Record<string, unknown> = {}) => {
  const importIdempotencyKey = newKey();
  const number = newNumber("INV");
  const made = await createOnce(
    base({ number, importIdempotencyKey, ...over }),
  );
  return { ...made, importIdempotencyKey, number };
};

/** An imported credit note issued elsewhere, linked to the invoice. */
const importedCredit = async (toInvoice: string, amount: string | null) => {
  const made = await createOnce(
    base({
      kind: "credit_note",
      number: newNumber("CN"),
      reason: "return",
      importIdempotencyKey: newKey(),
    }),
  );
  await asApp(db, org, (tx) =>
    createDocumentLinks(tx, {
      orgId: org,
      fromDocumentId: made.id,
      links: [{ toDocumentId: toInvoice, type: "credits", amount }],
    }),
  );
  return made;
};

const refused = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => e,
  );

describe("undoing an imported sale", () => {
  it("voiding an imported invoice frees its key; the same file can be imported again", async () => {
    const { id, importIdempotencyKey, number } = await importedInvoice();
    await act(id, "void");
    expect(await rowOf(id)).toMatchObject({
      status: "void",
      importIdempotencyKey: null,
    });
    const again = await createOnce(base({ number, importIdempotencyKey }));
    expect(again.created).toBe(true);
    expect(again.id).not.toBe(id);
    expect((await rowOf(id)).status).toBe("void");
  });

  it("refuses the void while a credit note credits the invoice, and passes once the credit is voided", async () => {
    const inv = await importedInvoice();
    const credit = await importedCredit(inv.id, "10.00");
    const err = await refused(act(inv.id, "void"));
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect((err as InvalidTransitionError).allowed).toContain(
      "void_credit_note",
    );
    expect(await rowOf(inv.id)).toMatchObject({
      status: "issued",
      importIdempotencyKey: inv.importIdempotencyKey,
    });
    await act(credit.id, "void");
    await act(inv.id, "void");
    expect(await rowOf(inv.id)).toMatchObject({
      status: "void",
      importIdempotencyKey: null,
    });
  });

  it("counts a link with no amount too", async () => {
    const inv = await importedInvoice();
    await importedCredit(inv.id, null);
    const err = await refused(act(inv.id, "void"));
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect((err as InvalidTransitionError).allowed).toContain(
      "void_credit_note",
    );
    expect((await rowOf(inv.id)).status).toBe("issued");
  });

  it("frees the import key of a voided imported bill", async () => {
    const importIdempotencyKey = newKey();
    const made = await createOnce(
      base({ kind: "bill", status: "booked", importIdempotencyKey }),
    );
    await act(made.id, "void");
    expect(await rowOf(made.id)).toMatchObject({
      status: "void",
      importIdempotencyKey: null,
    });
  });

  it("leaves an integration document alone: void as before, key kept, credit not asked", async () => {
    const inv = await importedInvoice({
      origin: "integration",
      integration: "mydata",
    });
    await importedCredit(inv.id, "10.00");
    await act(inv.id, "void");
    expect(await rowOf(inv.id)).toMatchObject({
      status: "void",
      importIdempotencyKey: inv.importIdempotencyKey,
    });
  });

  it("soft deleting an imported draft frees its key; the same file can be imported again", async () => {
    const importIdempotencyKey = newKey();
    const made = await createOnce(
      base({
        issuer: "opentab",
        status: "draft",
        number: null,
        importIdempotencyKey,
      }),
    );
    await asApp(db, org, (tx) =>
      softDeleteDocument(tx, { orgId: org, documentId: made.id }),
    );
    expect((await rowOf(made.id)).importIdempotencyKey).toBeNull();
    const again = await createOnce(
      base({
        issuer: "opentab",
        status: "draft",
        number: null,
        importIdempotencyKey,
      }),
    );
    expect(again.created).toBe(true);
    expect(again.id).not.toBe(made.id);
  });
});
