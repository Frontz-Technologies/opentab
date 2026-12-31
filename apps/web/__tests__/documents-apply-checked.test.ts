import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { planFor, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder, cardHolder } = vi.hoisted(() => ({
  cardHolder: { fail: false },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/suggest", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/documents/suggest")>();
  return {
    ...actual,
    raiseSuggestion: (...args: Parameters<typeof actual.raiseSuggestion>) => {
      if (cardHolder.fail) throw new Error("The card was not raised");
      return actual.raiseSuggestion(...args);
    },
  };
});
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import {
  applyChecked,
  releaseSourceRecords,
  resolveFlag,
  type ReconciledDoc,
  type Tx,
} from "@/lib/documents";
import { insertBill } from "@/lib/documents/bill-draft";
import { identityFromFields } from "@/lib/documents/identity";
import { raiseSuggestion } from "@/lib/documents/suggest";

describe("applyChecked", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `checked-${(n += 1)}-${randomUUID()}`);

  /** What a person types: 100.00 + 24% VAT = 124.00, number TPY12, tax ID 123456789. */
  const typed = async (
    org: string,
    over: {
      number?: string;
      total?: string;
      vat?: string;
      taxId?: string;
    } = {},
  ): Promise<ReconciledDoc> => {
    const {
      number = "TPY12",
      total = "124.00",
      vat = "24.00",
      taxId = "123456789",
    } = over;
    const plan = await planFor(db(), org, total, vat, { number });
    plan.bill.document.counterpartyTaxId = taxId || null;
    return {
      entity: "expense",
      identity: identityFromFields({
        direction: "purchase",
        partyTaxId: taxId,
        partyName: "Supplier SA",
        number,
        issueDate: "2026-03-10",
        currency: "EUR",
        amount: total,
        bookedVat: vat,
      }),
      insert: async (tx, key) => (await insertBill(tx, plan.bill, key)).id,
    };
  };

  const check = async (
    org: string,
    attemptId: string,
    separate = false,
    doc?: ReconciledDoc,
  ) =>
    applyChecked(dbHolder.current, org, doc ?? (await typed(org)), {
      idempotencyKey: `form:${attemptId}`,
      separate,
    });

  const billsOf = (org: string) => purchasesOf(db(), org);

  it("saves a document nobody has, under the form's key", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const result = await check(org, id);
    expect(result).toMatchObject({ kind: "saved", replayed: false });
    const [row] = await billsOf(org);
    expect(row.importIdempotencyKey).toBe(`form:${id}`);
    expect(row.number).toBe("TPY12");
  });

  it("returns the booked bill of the same document and saves nothing", async () => {
    const org = await newOrg();
    const booked = await seedBill(db(), org);
    const result = await check(org, randomUUID());
    expect(result).toMatchObject({
      kind: "existing",
      decision: { kind: "link", target: { type: "expense", id: booked.id } },
    });
    const rows = await billsOf(org);
    expect(rows).toHaveLength(1);
    expect(rows[0].importIdempotencyKey).toBeNull();
  });

  it("reviews the same number with another total, and names the amount", async () => {
    const org = await newOrg();
    await seedBill(db(), org);
    const doc = await typed(org, { total: "248.00", vat: "48.00" });
    const result = await check(org, randomUUID(), false, doc);
    expect(result.kind).toBe("existing");
    if (result.kind !== "existing") return;
    expect(result.decision.kind).toBe("review");
    if (result.decision.kind !== "review") return;
    expect(result.decision.differences.map((d) => d.field)).toContain("amount");
    expect(await billsOf(org)).toHaveLength(1);
  });

  it("saves the bill and links the waiting record when their values agree", async () => {
    const org = await newOrg();
    const waiting = await storedRow(db(), org);
    const result = await check(org, randomUUID());
    expect(result.kind).toBe("saved");
    if (result.kind !== "saved") return;
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.documentId).toBe(result.id);
    expect(row.linkMethod).toBe(INBOUND_DOCUMENT_LINK_METHOD.NEW);
  });

  it("shows a review and saves nothing when the waiting record books other VAT", async () => {
    const org = await newOrg();
    const waiting = await storedRow(db(), org, { bookedVat: "10.00" });
    const result = await check(org, randomUUID());
    expect(result).toMatchObject({
      kind: "existing",
      decision: { kind: "review" },
    });
    expect(await billsOf(org)).toHaveLength(0);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("returns the same bill for the same attempt, one after the other", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const first = await check(org, id);
    const second = await check(org, id);
    expect(first).toMatchObject({ kind: "saved", replayed: false });
    expect(second).toMatchObject({ kind: "saved", replayed: true });
    expect(second.kind === "saved" && first.kind === "saved" && second.id).toBe(
      first.kind === "saved" && first.id,
    );
    expect(await billsOf(org)).toHaveLength(1);
  });

  it("replays by key before it decides: the saved bill is no match for itself", async () => {
    const org = await newOrg();
    const id = randomUUID();
    await check(org, id);
    // The saved bill now matches the typed document: only the replay saves the panel.
    const again = await check(org, id);
    expect(again).toMatchObject({ kind: "saved", replayed: true });
  });

  it("makes one bill when the same attempt runs twice at once", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const results = await Promise.all([check(org, id), check(org, id)]);
    expect(results.filter((r) => r.kind === "saved")).toHaveLength(2);
    expect(await billsOf(org)).toHaveLength(1);
  });

  it("lets one of two tabs save and shows the other the bill", async () => {
    const org = await newOrg();
    const results = await Promise.all([
      check(org, randomUUID()),
      check(org, randomUUID()),
    ]);
    const saved = results.filter((r) => r.kind === "saved");
    const existing = results.filter((r) => r.kind === "existing");
    expect(saved).toHaveLength(1);
    expect(existing).toHaveLength(1);
    const [row] = await billsOf(org);
    expect(existing[0]).toMatchObject({
      decision: { kind: "link", target: { type: "expense", id: row.id } },
    });
  });

  it("saves a separate bill although one matches, once per attempt", async () => {
    const org = await newOrg();
    await seedBill(db(), org);
    const id = randomUUID();
    const first = await check(org, id, true);
    const second = await check(org, id, true);
    expect(first).toMatchObject({ kind: "saved", replayed: false });
    expect(second).toMatchObject({ kind: "saved", replayed: true });
    expect(await billsOf(org)).toHaveLength(2);
  });

  it("saves a document with neither number nor tax ID", async () => {
    const org = await newOrg();
    await seedBill(db(), org);
    const doc = await typed(org, { number: "", taxId: "" });
    const result = await check(org, randomUUID(), false, doc);
    expect(result.kind).toBe("saved");
  });

  it("saves a document with the same tax ID and no number, near an older one", async () => {
    const org = await newOrg();
    await seedBill(db(), org, { supplierInvoiceNumber: null });
    const doc = await typed(org, { number: "" });
    const result = await check(org, randomUUID(), false, doc);
    expect(result.kind).toBe("saved");
  });

  it("does not replay another organisation's attempt", async () => {
    const orgA = await newOrg();
    const orgB = await newOrg();
    const id = randomUUID();
    await check(orgA, id);
    const result = await check(orgB, id);
    expect(result).toMatchObject({ kind: "saved", replayed: false });
    expect(await billsOf(orgB)).toHaveLength(1);
  });

  describe("a typed document that may be one the user has (suggestion card)", () => {
    const flagsOf = (org: string) =>
      db().select().from(documentFlags).where(eq(documentFlags.orgId, org));

    /** The older bill has no number: same supplier, 124.00, the same day. */
    const withOlder = async (org: string) =>
      seedBill(db(), org, { supplierInvoiceNumber: null });

    it("SC-1 saves it and raises the card in the same write", async () => {
      const org = await newOrg();
      const older = await withOlder(org);
      const doc = await typed(org, { number: "" });
      const result = await check(org, randomUUID(), false, doc);
      expect(result.kind).toBe("saved");
      if (result.kind !== "saved") return;
      const [flag] = await flagsOf(org);
      expect(await flagsOf(org)).toHaveLength(1);
      expect(flag).toMatchObject({
        kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
        status: DOCUMENT_FLAG_STATUS.OPEN,
        documentId: result.id,
        relatedDocumentId: older.id,
        inboundDocumentId: null,
      });
      expect(flag.detailJson).toMatchObject({
        reason: "suggested",
        documentAmount: "124.00",
      });
    });

    it("SC-5 Same document on a typed card keeps the older bill alone", async () => {
      const org = await newOrg();
      const older = await withOlder(org);
      await check(org, randomUUID(), false, await typed(org, { number: "" }));
      const [flag] = await flagsOf(org);

      expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
        kind: "resolved",
      });

      const live = (await billsOf(org)).filter((b) => b.status !== "void");
      expect(live.map((b) => b.id)).toEqual([older.id]);
    });

    it("SC-1 rolls the bill back when the card fails", async () => {
      const org = await newOrg();
      await withOlder(org);
      const doc = await typed(org, { number: "" });
      cardHolder.fail = true;
      try {
        await expect(check(org, randomUUID(), false, doc)).rejects.toThrow(
          "The card was not raised",
        );
      } finally {
        cardHolder.fail = false;
      }
      expect(await billsOf(org)).toHaveLength(1);
      expect(await flagsOf(org)).toHaveLength(0);
    });

    it("SC-2 a replayed attempt raises no second card", async () => {
      const org = await newOrg();
      await withOlder(org);
      const id = randomUUID();
      const doc = await typed(org, { number: "" });
      await check(org, id, false, doc);
      const again = await check(org, id, false, doc);
      expect(again).toMatchObject({ kind: "saved", replayed: true });
      expect(await billsOf(org)).toHaveLength(2);
      expect(await flagsOf(org)).toHaveLength(1);
    });

    it("SC-3 saves with no card when the older bill is gone at the raise", async () => {
      const org = await newOrg();
      const result = await check(org, randomUUID());
      if (result.kind !== "saved") throw new Error("not saved");
      await db().transaction((tx) =>
        raiseSuggestion(
          tx as unknown as Tx,
          org,
          { rowId: null, amount: "124.00" },
          result.id,
          randomUUID(),
        ),
      );
      expect(await billsOf(org)).toHaveLength(1);
      expect(await flagsOf(org)).toHaveLength(0);
    });

    it("saves it apart with no card when the person said so", async () => {
      const org = await newOrg();
      await withOlder(org);
      const doc = await typed(org, { number: "" });
      const result = await check(org, randomUUID(), true, doc);
      expect(result.kind).toBe("saved");
      expect(await flagsOf(org)).toHaveLength(0);
    });

    it("raises no card when the older bill has another amount", async () => {
      const org = await newOrg();
      await withOlder(org);
      const doc = await typed(org, {
        number: "",
        total: "62.00",
        vat: "12.00",
      });
      const result = await check(org, randomUUID(), false, doc);
      expect(result.kind).toBe("saved");
      expect(await flagsOf(org)).toHaveLength(0);
    });
  });

  describe("releaseSourceRecords", () => {
    it("puts a record linked to a deleted bill back to waiting", async () => {
      const org = await newOrg();
      const waiting = await storedRow(db(), org);
      const result = await check(org, randomUUID());
      if (result.kind !== "saved") throw new Error("not saved");
      await db().transaction(async (tx) => {
        await releaseSourceRecords(tx as unknown as Tx, org, result.id);
        await tx
          .delete(documents)
          .where(and(eq(documents.id, result.id), eq(documents.orgId, org)));
      });
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, waiting.id));
      expect(row).toMatchObject({
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
        documentId: null,
        linkMethod: null,
      });
      // A later typed save links it again.
      const again = await check(org, randomUUID());
      expect(again.kind).toBe("saved");
      const [linked] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, waiting.id));
      expect(linked.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    });
  });
});
