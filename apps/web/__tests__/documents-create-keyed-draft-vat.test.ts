import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  documentAttachments,
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { editedByPerson, purchasesOf, seedBill } from "./helpers/purchase-view";

/**
 * A keyed draft left by an older two-step attempt is adopted only when total,
 * currency and booked VAT match. On mismatch: rollback, amount_mismatch flag, no second expense.
 */
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
// One turn per organisation at a time; a nested call of the holder runs at once.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));

import { draftKeyFor } from "@/lib/inbox";
import { claimAndFillInOwnTx } from "./helpers/claim-and-fill-in-own-tx";
import { normalizeDocumentNumber } from "@/lib/books";
import { seedFile } from "./helpers/documents-fixtures";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

const provider = "../lib/country/providers/gr/integrations/mydata/inbound";
const { fillMissingVat } = await import(`${provider}/fill-vat`);

describe("create expense from a document: the keyed draft's VAT disagrees", () => {
  let teardown: () => Promise<void>;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function seedDoc(
    overrides: Partial<typeof inboxItems.$inferInsert>,
    forOrg: string,
  ) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: forOrg,
        kind: "bill",
        source: "mydata_received",
        externalRef: `KEYED-VAT-${counter}`,
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: normalizeDocumentNumber("TPY 0012"),
        ...overrides,
      })
      .returning();
    return row;
  }

  it("flags a keyed draft whose VAT disagrees and leaves it untouched", async () => {
    const org = await seedOrg(dbHolder.current, "keyed-vat-one");
    // An older two-step try left this draft under the row's key. Its number
    // matches no match rule, so the record goes on to the keyed-draft path.
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const draft = await seedBill(dbHolder.current, org, {
      importKey: draftKeyFor(doc),
      supplierInvoiceNumber: "ZZZ99",
    });

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result).toEqual({
      kind: "unsupported",
      reason: "amount_mismatch",
    });
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      documentId: draft.id,
      inboxItemId: doc.id,
    });
    // The record shows both VATs, so the user can decide.
    expect(flag.detailJson).toMatchObject({
      documentVat: "30.00",
      canonicalVat: "24.00",
    });

    // The claim rolled back: the row is still unmatched and unlinked.
    const [after] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, doc.id));
    expect(after.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(after.documentId).toBeNull();

    // The draft was not touched, and no second bill exists.
    expect(await purchasesOf(dbHolder.current, org)).toMatchObject([
      { id: draft.id, total: "124.00", taxAmount: "24.00" },
    ]);
  });

  it.each([false, true])(
    "reuses and fills only an untouched keyed draft (edited: %s)",
    async (edited) => {
      const org = await seedOrg(dbHolder.current, `keyed-fill-${edited}`);
      const doc = await seedDoc(
        {
          bookedVat: "24.00",
          rawPayloadJson: invoice("400000000000001", {
            lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
          }),
        },
        org,
      );
      const draft = await seedBill(dbHolder.current, org, {
        importKey: draftKeyFor(doc),
        supplierInvoiceNumber: "ZZZ99",
        taxAmount: "0.00",
      });
      if (edited) await editedByPerson(dbHolder.current, org, draft.id);

      const result = await createExpenseFromSourceRecord(org, doc.id, {
        afterLink: fillMissingVat,
      });

      expect(result).toEqual(
        edited
          ? { kind: "unsupported", reason: "amount_mismatch" }
          : { kind: "exists", expenseId: draft.id },
      );
      expect(await purchasesOf(dbHolder.current, org)).toMatchObject([
        { id: draft.id, total: "124.00", taxAmount: edited ? "0.00" : "24.00" },
      ]);
      const [after] = await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, doc.id));
      expect(after.documentId).toBe(edited ? null : draft.id);
      const flags = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, org));
      expect(flags).toHaveLength(edited ? 1 : 0);
    },
  );

  it.each([{ total: "150.00" }, { currencyCode: "USD" }])(
    "does not link or attach when the matched expense changes: %j",
    async (edit) => {
      const org = await seedOrg(
        dbHolder.current,
        `link-drift-${Object.keys(edit)[0]}`,
      );
      const doc = await seedDoc(
        {
          bookedVat: "24.00",
          fileId: (
            await seedFile(dbHolder.current, org, {
              sha256: "a".repeat(64),
              originalName: "receipt.pdf",
            })
          ).id,
        },
        org,
      );
      const bill = await seedBill(dbHolder.current, org, edit);

      expect(
        await claimAndFillInOwnTx(
          dbHolder.current,
          org,
          doc,
          bill.id,
          INBOX_ITEM_LINK_METHOD.VAT_NUMBER_AMOUNT,
        ),
      ).not.toBe("linked");
      const [after] = await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, doc.id));
      expect(after.documentId).toBeNull();
      expect(
        await dbHolder.current
          .select()
          .from(documentAttachments)
          .where(eq(documentAttachments.documentId, bill.id)),
      ).toHaveLength(0);
    },
  );

  it("closes the named possible_duplicate card when the keyed draft's VAT disagrees, leaving one open card", async () => {
    const org = await seedOrg(dbHolder.current, "keyed-vat-close");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const draft = await seedBill(dbHolder.current, org, {
      importKey: draftKeyFor(doc, { own: true }),
      supplierInvoiceNumber: "ZZZ99",
    });
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboxItemId: doc.id,
        documentId: draft.id,
        detailJson: {},
      })
      .returning();

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      closeFlagId: named.id,
    });

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      documentId: draft.id,
    });
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await purchasesOf(dbHolder.current, org);
    expect(rows).toHaveLength(1);
  });
});
