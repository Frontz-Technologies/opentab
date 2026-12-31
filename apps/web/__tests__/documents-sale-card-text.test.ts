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
  DOCUMENT_FLAG_KIND,
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  saleRow,
  seedCreditNote,
  seedFlag,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";
import elMessages from "../messages/el.json";
import enMessages from "../messages/en.json";
import esMessages from "../messages/es.json";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { seedBill } from "./helpers/purchase-view";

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
  getFormatter: vi.fn(),
}));

import { settleSale } from "@/lib/documents/settle-sale";
import {
  describeExceptions,
  groupKey,
  listExceptions,
  type ExceptionView,
} from "@/lib/documents";
import { REVIEW_REASONS, WRITE_REASONS } from "@/lib/documents/reconcile-types";
import { cardLines, showsMismatchLine } from "@/app/(app)/documents/todo-list";
import { cardHref } from "@/app/(app)/documents/card-href";

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

type Messages = Record<string, unknown>;
const MESSAGES = { en: enMessages, el: elMessages, es: esMessages };
const load = (locale: string) =>
  MESSAGES[locale as keyof typeof MESSAGES].documents as Messages;
const en = load("en");
const lookup = (messages: Messages, key: string) =>
  key
    .split(".")
    .reduce<unknown>((o, k) => (o as Messages | undefined)?.[k], messages);

/** English texts: a missing key throws, so a card never prints a raw key. */
const t = ((key: string, vars: Record<string, string> = {}) => {
  const text = lookup(en, key);
  if (typeof text !== "string") throw new Error(`missing text ${key}`);
  return text.replace(/\{(\w+)\}/g, (_m, name) => vars[name] ?? `{${name}}`);
}) as Parameters<typeof cardLines>[0];
const sentence = (reason: string) =>
  lookup(en, `todo.decision.${reason}`) as string;

const settle = (row: InboundDocument) =>
  settleSale(row.orgId, row, {
    buildInvoice: async () => ({ invoiceId: "x" }),
    buildCreditNote: async () => ({ creditNoteId: "x" }),
  } as never);
const credit = (over: Partial<typeof inboundDocuments.$inferInsert> = {}) =>
  saleRow(db(), orgId, {
    kind: "credit_note",
    amount: "50.00",
    bookedVat: "9.68",
    ...over,
  });
const fifty = (over: Parameters<typeof seedCreditNote>[2] = {}) =>
  seedCreditNote(db(), orgId, { total: "50.00", vat: "9.68", ...over });

const fmt = { numberFormat: undefined, day: (d: string | null) => d };
/** The lines of the card, one per fact, as the page prints them. */
const textOf = (view: ExceptionView) =>
  cardLines(t, view, view.flagDetail, fmt, groupKey(view)).join("\n");

async function views() {
  return describeExceptions(orgId, await listExceptions(orgId));
}
/** The text the Inbox card prints for the one flag of the org. */
async function cardOfOne() {
  const all = await views();
  expect(all).toHaveLength(1);
  return textOf(all[0]);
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
    const text = await cardOfOne();
    expect(text).toContain(sentence("values_differ"));
    expect(text).toMatch(/Amount: yours .*60[.,]00.*source .*50[.,]00/);
  });

  it("shows another VAT", async () => {
    await fifty({ vat: "0.00" });
    await settle(await credit());
    expect(await cardOfOne()).toContain("VAT: yours");
  });

  it("shows your amount in your currency when the currency differs too", async () => {
    await fifty({ total: "60.00", currencyCode: "USD" });
    await settle(await credit());
    const text = await cardOfOne();
    expect(text).toMatch(/\$\s?60[.,]00/);
    expect(text).toMatch(/€\s?50[.,]00|50[.,]00\s?€/);
    expect(text).toContain("Currency: yours USD, source EUR");
  });

  it("says that several documents fit", async () => {
    await fifty({ total: "60.00" });
    await fifty({ total: "70.00", number: "A-0040" });
    await settle(await credit());
    const [first, ...candidates] = (await cardOfOne()).split("\n");
    expect(first).toBe(sentence("several"));
    expect(candidates).toHaveLength(2);
    expect(candidates.join("\n")).toContain("A-0040");
  });

  it("F8: a cancelled credit note is cancelled, and the date that differs is shown", async () => {
    await fifty({
      status: "void",
      issueDate: "2026-03-12",
    });
    await settle(await credit());
    const text = await cardOfOne();
    expect(text).toContain(sentence("cancelled"));
    expect(text).toContain("Date: yours 2026-03-12, source 2026-03-10");
  });

  it("F7: a record with no number says why and what differs, for a credit note", async () => {
    await fifty();
    await settle(
      await credit({
        documentNumber: null,
        documentNumberNormalized: null,
        bareNumber: null,
      }),
    );
    const [view] = await views();
    expect(view.flagKind).toBe("possible_duplicate");
    const text = textOf(view);
    expect(text).toContain(sentence("number_missing"));
    expect(text).toContain("Number: yours A 0040, source -");
  });
});

describe("the card of a sale invoice review", () => {
  it.each([
    ["another amount", { total: "130.00" }, "Yours: "],
    ["another VAT", { vat: "0.00" }, "VAT:"],
  ])("%s says the reason and the difference", async (_n, over, label) => {
    await seedInvoice(db(), orgId, over);
    await settle(await saleRow(db(), orgId));
    const text = await cardOfOne();
    expect(text).toContain(sentence("values_differ"));
    expect(text).toContain(label);
  });

  it("F8: a cancelled invoice is cancelled, and the date that differs is shown", async () => {
    await seedInvoice(db(), orgId, {
      status: "void",
      issueDate: "2026-03-12",
    });
    await settle(await saleRow(db(), orgId));
    const text = await cardOfOne();
    expect(text).toContain(sentence("cancelled"));
    expect(text).toContain("Date: yours 2026-03-12, source 2026-03-10");
  });

  it("F9: two typed invoices of one number say that several fit", async () => {
    await seedInvoice(db(), orgId, { number: "A 901" });
    await seedInvoice(db(), orgId, { number: "A-901" });
    await settle(
      await saleRow(db(), orgId, {
        documentNumber: "A 901",
        documentNumberNormalized: "A901",
        bareNumber: "901",
      }),
    );
    expect(await cardOfOne()).toContain(sentence("several"));
  });

  it("F7: a record with no number says why and what differs, for an invoice", async () => {
    await seedInvoice(db(), orgId);
    await settle(
      await saleRow(db(), orgId, {
        documentNumber: null,
        documentNumberNormalized: null,
        bareNumber: null,
      }),
    );
    const [view] = await views();
    expect(view.flagKind).toBe("possible_duplicate");
    const text = textOf(view);
    expect(text).toContain(sentence("number_missing"));
    expect(text).toContain("Number: yours A 0040, source -");
  });
});

describe("CT-6 the cancelled card", () => {
  const cases = [
    ["no target", "none", "todo.cancelled.noTarget"],
    ["an expense", "expense", "todo.cancelled.kept"],
    ["an invoice", "invoice", "todo.cancelled.kept"],
    ["a credit note", "credit_note", "todo.cancelled.kept"],
  ] as const;
  it.each(cases)(
    "with %s and no detail says one line",
    async (_n, target, key) => {
      const row = await saleRow(db(), orgId);
      await seedFlag(db(), orgId, {
        kind: "cancelled_in_source",
        inboundDocumentId: row.id,
        documentId:
          target === "expense"
            ? (await seedBill(db(), orgId)).id
            : target === "invoice"
              ? (await seedInvoice(db(), orgId)).id
              : target === "credit_note"
                ? (await fifty()).id
                : null,
      });
      const view = (await views()).find(
        (v) => v.flagKind === "cancelled_in_source",
      )!;
      expect(textOf(view)).toBe(lookup(en, key));
    },
  );
});

describe("a cancelled card with no target of its own", () => {
  it("says the record was booked and links to what it is matched to now", async () => {
    const expense = await seedBill(db(), orgId);
    const row = await saleRow(db(), orgId, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      documentId: expense.id,
    });
    await seedFlag(db(), orgId, {
      kind: "cancelled_in_source",
      inboundDocumentId: row.id,
    });
    const view = (await views()).find(
      (v) => v.flagKind === "cancelled_in_source",
    )!;
    expect(textOf(view)).toBe(lookup(en, "todo.cancelled.kept"));
    expect(cardHref(view.target)).toBe(`/expenses/${expense.id}`);
  });
});

describe("every flag kind, reason and target has a card text", () => {
  // A confirmed zero VAT is a record of a decision, not a card; a suggestion
  // has its own text and test (documents-suggest-card.test.ts).
  const FLAG_KINDS = Object.values(DOCUMENT_FLAG_KIND).filter(
    (k) =>
      k !== DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED &&
      k !== DOCUMENT_FLAG_KIND.SUGGESTED_MATCH &&
      // Shown only for a bill a file paid: documents-s3-paid covers it.
      k !== DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED &&
      // Its group says all of it: no line of its own.
      k !== DOCUMENT_FLAG_KIND.LIKE_CANCELLED,
  );
  const targets = ["none", "invoice", "expense", "credit_note"] as const;
  const withDiffs = [false, true];
  const differences = [
    { field: "date", ours: "2026-03-12", theirs: "2026-03-10" },
    { field: "amount", ours: "130.00", theirs: "124.00" },
  ];

  it("never prints nothing, a raw key or equal amounts alone", async () => {
    const wanted = new Map<string, { reason: string; diffs: boolean }>();
    for (const kind of FLAG_KINDS) {
      for (const reason of REVIEW_REASONS) {
        for (const target of targets) {
          for (const diffs of withDiffs) {
            const row = await saleRow(db(), orgId);
            const invoiceId =
              target === "invoice"
                ? (
                    await seedInvoice(db(), orgId, {
                      number: `T${wanted.size}`,
                    })
                  ).id
                : null;
            const expenseId =
              target === "expense" ? (await seedBill(db(), orgId)).id : null;
            const creditNoteId =
              target === "credit_note"
                ? (
                    await seedCreditNote(db(), orgId, {
                      number: `C${wanted.size}`,
                    })
                  ).id
                : null;
            const [flag] = await db()
              .insert(documentFlags)
              .values({
                orgId,
                kind,
                documentId: invoiceId ?? creditNoteId ?? expenseId,
                inboundDocumentId: row.id,
                detailJson: {
                  documentAmount: "124.00",
                  canonicalAmount: target === "none" ? null : "124.00",
                  reason,
                  ...(diffs && { differences }),
                },
              })
              .returning({ id: documentFlags.id });
            wanted.set(flag.id, { reason, diffs });
          }
        }
      }
    }
    const all = (await views()).filter((v) => wanted.has(v.flagId ?? ""));
    expect(all).toHaveLength(wanted.size);
    for (const view of all) {
      const { reason, diffs } = wanted.get(view.flagId!)!;
      const text = textOf(view);
      const label = `${view.flagKind} ${reason} ${view.invoiceId ? "invoice" : view.expenseId ? "expense" : view.creditNoteId ? "credit_note" : "none"} ${diffs}`;
      expect(text, label).not.toBe("");
      expect(text, label).not.toMatch(/todo\.|\{\w+\}/);
      if (view.flagKind === "cancelled_in_source") {
        // The kind says it, whatever reason or differences are stored.
        expect(text, label).toMatch(/^The tax office cancelled /);
        continue;
      }
      expect(text, label).toContain(sentence(reason));
      if (diffs) {
        expect(text, label).toContain("Date:");
        const amounts =
          view.reason === "amounts" && showsMismatchLine(groupKey(view));
        if (!amounts) expect(text, label).toContain("Amount:");
      }
    }
  }, 120_000);

  it.each(["en", "el", "es"])(
    "%s has every reason and difference text",
    (locale) => {
      const messages = load(locale);
      for (const reason of [...REVIEW_REASONS, ...WRITE_REASONS]) {
        expect(
          lookup(messages, `todo.decision.${reason}`),
          reason,
        ).toBeTruthy();
      }
      for (const key of [
        "cancelled.kept",
        "cancelled.noTarget",
        "candidate",
        "candidateLine",
        "candidatesMore",
      ]) {
        expect(lookup(messages, `todo.${key}`), key).toBeTruthy();
      }
      for (const field of [
        "amount",
        "vat",
        "currency",
        "date",
        "number",
        "party",
      ]) {
        expect(lookup(messages, `todo.diff.${field}`), field).toBeTruthy();
      }
    },
  );
});
