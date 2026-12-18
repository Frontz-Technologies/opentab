import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  CREDIT_NOTE_STATUS,
  creditNotes,
  documentFlags,
  INVOICE_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  saleRow,
  seedCreditNote,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";
import { readFileSync } from "node:fs";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
}));

import { settleSale } from "@/lib/documents/settle-sale";
import { describeExceptions, listExceptions } from "@/lib/documents";
import { REVIEW_REASONS } from "@/lib/documents/reconcile-types";
import { mismatchLine } from "@/app/(app)/documents/todo-list";

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const t = ((key: string, vars?: Record<string, string>) =>
  vars ? `${key} ${Object.values(vars).join("|")}` : key) as Parameters<
  typeof mismatchLine
>[0];

const settle = (row: InboundDocument) =>
  settleSale(row.orgId, row, {
    buildInvoice: async () => ({ invoiceId: "x" }),
    buildCreditNote: async () => ({ creditNoteId: "x" }),
  } as never);
const credit = () =>
  saleRow(db(), orgId, {
    kind: "credit_note",
    amount: "50.00",
    bookedVat: "9.68",
  });
const fifty = (over: Partial<typeof creditNotes.$inferInsert> = {}) =>
  seedCreditNote(db(), orgId, { total: "50.00", taxAmount: "9.68", ...over });

/** The text the Inbox card prints for the one number conflict of the org. */
async function cardText() {
  const rows = await listExceptions(orgId);
  const views = await describeExceptions(orgId, rows);
  const [view] = views.filter((v) => v.flagKind === "number_conflict");
  return mismatchLine(t, view, view.flagDetail!, undefined);
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-card-${++slug}`);
});

describe("the card of a sale credit note review", () => {
  it("shows another amount, with both values", async () => {
    await fifty({ total: "60.00" });
    await settle(await credit());
    const text = await cardText();
    expect(text).toContain("todo.diff.amount");
    expect(text).toMatch(/60[.,]00/);
    expect(text).toMatch(/50[.,]00/);
  });

  it("shows another VAT", async () => {
    await fifty({ taxAmount: "0.00" });
    await settle(await credit());
    expect(await cardText()).toContain("todo.diff.vat");
  });

  it("shows another currency", async () => {
    await fifty({ currencyCode: "USD" });
    await settle(await credit());
    expect(await cardText()).toContain("todo.diff.currency");
  });

  it("shows your amount in your currency when the currency differs too", async () => {
    await fifty({ total: "60.00", currencyCode: "USD" });
    await settle(await credit());
    const text = await cardText();
    expect(text).toMatch(/\$\s?60[.,]00/);
    expect(text).toMatch(/€\s?50[.,]00|50[.,]00\s?€/);
  });

  it("says that several documents fit", async () => {
    await fifty({ total: "60.00" });
    await fifty({ total: "70.00", creditNoteNumber: "A-0040" });
    await settle(await credit());
    expect(await cardText()).toBe("todo.decision.several");
  });

  it("says a cancelled credit note is cancelled, even when the date differs too", async () => {
    await fifty({
      status: CREDIT_NOTE_STATUS.CANCELLED,
      issueDate: "2026-03-12",
    });
    await settle(await credit());
    expect(await cardText()).toBe("todo.review.cancelled");
  });
});

describe("the card of a sale invoice review is never empty", () => {
  it.each([
    ["another amount", { total: "130.00" }],
    ["another VAT", { taxAmount: "0.00" }],
    [
      "a cancelled invoice that also differs",
      {
        status: INVOICE_STATUS.CANCELLED,
        total: "130.00",
      },
    ],
  ])("%s", async (_n, over) => {
    await seedInvoice(db(), orgId, over);
    await settle(await saleRow(db(), orgId));
    expect(await cardText()).not.toBe("");
  });

  it("says a cancelled invoice is cancelled, even when the date differs", async () => {
    await seedInvoice(db(), orgId, {
      status: INVOICE_STATUS.CANCELLED,
      issueDate: "2026-03-12",
    });
    await settle(await saleRow(db(), orgId));
    expect(await cardText()).toBe("todo.review.cancelled");
  });
});

describe("every review reason has a card text", () => {
  it.each(REVIEW_REASONS)(
    "%s: a credit note flag with no differences says the reason",
    async (reason) => {
      const row = await saleRow(db(), orgId, {
        kind: "credit_note",
        amount: "50.00",
      });
      await db()
        .insert(documentFlags)
        .values({
          orgId,
          kind: "number_conflict",
          inboundDocumentId: row.id,
          detailJson: {
            documentAmount: "50.00",
            canonicalAmount: null,
            reason,
          },
        });
      const text = await cardText();
      expect(text).not.toBe("");
      if (reason !== "cancelled") {
        expect(text).toBe(`todo.decision.${reason}`);
      }
    },
  );

  it.each(["en", "el", "es"])("%s has every reason text", (locale) => {
    const messages = JSON.parse(
      readFileSync(`messages/${locale}.json`, "utf8"),
    );
    for (const reason of REVIEW_REASONS) {
      expect(messages.documents.todo.decision[reason]).toBeTruthy();
    }
  });
});
