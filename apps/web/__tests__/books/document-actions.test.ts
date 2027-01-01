import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents } from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentLink,
  DocumentNotFoundError,
  InvalidTransitionError,
  PeriodClosedError,
  restoreDocument,
  searchDocuments,
  softDeleteDocument,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  addLine,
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

const act = (orgId: string, documentId: string, action: string, over = {}) =>
  asApp(db, orgId, (tx) =>
    applyTransition(tx, { orgId, documentId, action, ...over }),
  );
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];
const draft = async (kind: "invoice" | "credit_note", orgId = orgA) => {
  const id = await createDocument(db, orgId, kind, {
    status: "draft",
    number: null,
  });
  await addLine(db, orgId, id);
  return id;
};

describe("applyTransition", () => {
  it("issues a draft: status, number from the series, issued_at", async () => {
    const a = await draft("invoice");
    const b = await draft("invoice");
    expect(await act(orgA, a, "issue")).toEqual({
      status: "issued",
      number: "INV-0001",
    });
    expect((await act(orgA, b, "issue")).number).toBe("INV-0002");
    const row = await rowOf(a);
    expect(row.issuedAt).not.toBeNull();
    expect(row.seriesId).not.toBeNull();
  });

  it("refuses an allowed action that changes no status", async () => {
    const id = await draft("invoice");
    await expect(act(orgA, id, "update")).rejects.toMatchObject({
      code: "not_a_transition",
    });
  });

  it("refuses to issue a draft with no lines", async () => {
    const id = await createDocument(db, orgA, "invoice", {
      status: "draft",
      number: null,
    });
    await expect(act(orgA, id, "issue")).rejects.toMatchObject({
      code: "empty_document",
    });
  });

  it("numbers each kind in its own series", async () => {
    expect((await act(orgA, await draft("credit_note"), "issue")).number).toBe(
      "CN-0001",
    );
  });

  it("refuses a second issue and names what is allowed", async () => {
    const id = await draft("invoice");
    await act(orgA, id, "issue");
    const err = await act(orgA, id, "issue").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect((err as InvalidTransitionError).allowed).toEqual([
      "send",
      "record_payment",
      "void",
    ]);
  });

  it("sends a draft as issue plus sent_at, and an issued one again with its number and its first sent_at", async () => {
    const id = await draft("invoice");
    const first = await act(orgA, id, "send");
    expect(first.status).toBe("issued");
    expect(first.number).toMatch(/^INV-/);
    const sentAt = (await rowOf(id)).sentAt;
    expect(sentAt).not.toBeNull();
    const again = await act(orgA, id, "send", {
      now: new Date(Date.now() + 60_000),
    });
    expect(again.number).toBe(first.number);
    expect((await rowOf(id)).sentAt).toEqual(sentAt);
  });

  it("voids an invoice with a reason, but not one that has payments", async () => {
    const id = await createDocument(db, orgA, "invoice");
    await act(orgA, id, "void", { voidReason: "wrong client" });
    expect(await rowOf(id)).toMatchObject({
      status: "void",
      voidReason: "wrong client",
    });
    const paid = await createDocument(db, orgA, "invoice", {
      paidTotal: "10.00",
    });
    const err = await act(orgA, paid, "void").catch((e: unknown) => e);
    expect((err as InvalidTransitionError).allowed).toContain("void_payment");
    expect((await rowOf(paid)).status).toBe("issued");
  });

  it("blocks void until the credit note that credits the invoice is voided", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const credit = await createDocument(db, orgA, "credit_note");
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "40.00",
      }),
    );
    const err = await act(orgA, invoice, "void").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect((err as InvalidTransitionError).allowed).toContain(
      "void_credit_note",
    );
    expect((await rowOf(invoice)).status).toBe("issued");
    expect((await act(orgA, credit, "void")).status).toBe("void");
    expect((await act(orgA, invoice, "void")).status).toBe("void");
  });

  it("blocks void until an issued external credit note linked with no amount is voided", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const credit = await createDocument(db, orgA, "credit_note", {
      issuer: "external",
    });
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: null,
      }),
    );
    const err = await act(orgA, invoice, "void").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect((err as InvalidTransitionError).allowed).toContain(
      "void_credit_note",
    );
    expect((await rowOf(invoice)).status).toBe("issued");
    await db
      .update(documents)
      .set({ status: "void" })
      .where(eq(documents.id, credit));
    expect((await act(orgA, invoice, "void")).status).toBe("void");
  });

  it("searches invoices with no void while an issued credit note is linked", async () => {
    const credited = await createDocument(db, orgA, "invoice", {
      number: "S-1",
    });
    const issuedCredit = await createDocument(db, orgA, "credit_note", {
      number: "S-2",
    });
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: issuedCredit,
        toDocumentId: credited,
        type: "credits",
        amount: "40.00",
      }),
    );
    const plain = await createDocument(db, orgA, "invoice", { number: "S-3" });
    const draftCredit = await draft("credit_note");
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: draftCredit,
        toDocumentId: plain,
        type: "credits",
        amount: "40.00",
      }),
    );
    const find = async (number: string) => {
      const { rows } = await asApp(db, orgA, (tx) =>
        searchDocuments(tx, { orgId: orgA, kinds: ["invoice"], query: number }),
      );
      return rows[0];
    };
    expect((await find("S-1")).doc.id).toBe(credited);
    expect((await find("S-1")).allowedActions).not.toContain("void");
    expect((await find("S-3")).doc.id).toBe(plain);
    expect((await find("S-3")).allowedActions).toContain("void");
  });

  it("voids past a draft credit note, which then cannot be issued", async () => {
    const invoice = await createDocument(db, orgA, "invoice");
    const credit = await draft("credit_note");
    await asApp(db, orgA, (tx) =>
      createDocumentLink(tx, {
        orgId: orgA,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "40.00",
      }),
    );
    expect((await act(orgA, invoice, "void")).status).toBe("void");
    await expect(act(orgA, credit, "issue")).rejects.toMatchObject({
      code: "void_document",
    });
  });

  it("walks a quote through send, accept, convert and refuses accept from a draft", async () => {
    const q = await createDocument(db, orgA, "quote");
    await expect(act(orgA, q, "accept")).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
    for (const [action, status] of [
      ["send", "sent"],
      ["accept", "accepted"],
      ["convert", "converted"],
    ] as const) {
      expect((await act(orgA, q, action)).status).toBe(status);
    }
  });

  it("lets an invoice issued elsewhere only be voided", async () => {
    const id = await createDocument(db, orgA, "invoice", {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
      contactId: null,
      number: "A 12",
    });
    await expect(act(orgA, id, "send")).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
    expect((await act(orgA, id, "void")).status).toBe("void");
  });

  it("does not see another organisation's or an unknown document", async () => {
    const id = await draft("invoice");
    await expect(act(orgB, id, "issue")).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await expect(
      act(orgA, "00000000-0000-4000-8000-000000000000", "issue"),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
  });

  it("refuses a document dated in a closed period and keeps its number free", async () => {
    const org = await createOrg(db);
    await closePeriod(db, org, "2026-01-01", "2026-03-31");
    const inside = await draft("invoice", org);
    await db
      .update(documents)
      .set({ issueDate: "2026-03-31" })
      .where(eq(documents.id, inside));
    await expect(act(org, inside, "issue")).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
    const outside = await draft("invoice", org);
    await db
      .update(documents)
      .set({ issueDate: "2026-04-01" })
      .where(eq(documents.id, outside));
    expect((await act(org, outside, "issue")).number).toBe("INV-0001");
  });
});

describe("softDeleteDocument and restoreDocument", () => {
  const input = (orgId: string, documentId: string) => ({ orgId, documentId });

  it("deletes a draft, leaves only restore, and restores it", async () => {
    const id = await draft("invoice");
    await asApp(db, orgA, (tx) => softDeleteDocument(tx, input(orgA, id)));
    expect((await rowOf(id)).deletedAt).not.toBeNull();
    await expect(act(orgA, id, "issue")).rejects.toMatchObject({
      allowed: ["restore"],
    });
    await asApp(db, orgA, (tx) => restoreDocument(tx, input(orgA, id)));
    expect((await rowOf(id)).deletedAt).toBeNull();
  });

  it("refuses to delete an issued document or restore a live one", async () => {
    const issued = await createDocument(db, orgA, "invoice");
    await expect(
      asApp(db, orgA, (tx) => softDeleteDocument(tx, input(orgA, issued))),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
    const live = await draft("invoice");
    await expect(
      asApp(db, orgA, (tx) => restoreDocument(tx, input(orgA, live))),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("lets a draft in a closed period be deleted and restored", async () => {
    const org = await createOrg(db);
    await closePeriod(db, org, "2026-01-01", "2026-03-31");
    const id = await draft("invoice", org);
    await db
      .update(documents)
      .set({ issueDate: "2026-02-01" })
      .where(eq(documents.id, id));
    await asApp(db, org, (tx) => softDeleteDocument(tx, input(org, id)));
    expect((await rowOf(id)).deletedAt).not.toBeNull();
    await asApp(db, org, (tx) => restoreDocument(tx, input(org, id)));
    expect((await rowOf(id)).deletedAt).toBeNull();
  });
});
