import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import enMessages from "../messages/en.json";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, type InboxItem } from "@opentab/db/schema";
import {
  readFor,
  saleRow,
  seedFlag,
  seedInvoice,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));
vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
  getFormatter: vi.fn(),
}));

import { createFlag } from "@/lib/inbox/create-flag";
import { settlePurchase } from "@/lib/inbox/settle-purchase";
import { settleSale } from "@/lib/inbox/settle-sale";
import { groupKey, type ExceptionView } from "@/lib/inbox";
import { describeExceptions, listExceptions } from "./helpers/inbox-readers";
import { cardLines } from "@/app/(app)/documents/todo-list";

type Messages = Record<string, unknown>;
const en = enMessages.documents as Messages;
const lookup = (key: string) =>
  key.split(".").reduce<unknown>((o, k) => (o as Messages)?.[k], en);
const t = ((key: string, vars: Record<string, string | number> = {}) => {
  const text = lookup(key);
  if (typeof text !== "string") throw new Error(`missing text ${key}`);
  return text.replace(/\{(\w+)\}/g, (_m, n) => String(vars[n] ?? `{${n}}`));
}) as Parameters<typeof cardLines>[0];
const fmt = { numberFormat: undefined, day: (d: string | null) => d };
const linesOf = (view: ExceptionView) =>
  cardLines(t, view, view.flagDetail, fmt, groupKey(view));
const sentence = (reason: string) => lookup(`todo.decision.${reason}`);

describe("review cards say why and what differs", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;
  const newOrg = () => seedOrg(db(), `reasons-${(n += 1)}-${randomUUID()}`);

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const settle = (org: string, row: InboxItem) =>
    settlePurchase(org, row, {
      prepare: async () =>
        readFor(dbHolder.current, org, "124.00", "24.00", { trusted: true }),
    });
  /** Only the cards: a typed bill without a receipt is a row of its own. */
  const views = async (org: string) =>
    (await describeExceptions(org, await listExceptions(org))).filter(
      (v) => v.kind === "open_flag",
    );
  const flagOf = async (row: InboxItem) =>
    (
      await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboxItemId, row.id))
    )[0];
  const aside = async (org: string, over = {}) => {
    await seedBill(db(), org, over);
  };

  const REASONS: [string, (org: string) => Promise<InboxItem>][] = [
    [
      "several",
      async (org) => {
        await aside(org);
        await aside(org);
        return storedRow(db(), org);
      },
    ],
    [
      "no_date",
      async (org) => {
        await aside(org);
        return storedRow(db(), org, { issueDate: null });
      },
    ],
    [
      "series",
      async (org) => {
        await aside(org, { supplierInvoiceNumber: "12" });
        return storedRow(db(), org, {
          documentNumber: "TPY 12",
          documentNumberNormalized: "TPY12",
          bareNumber: "12",
        });
      },
    ],
    [
      "no_tax_id",
      async (org) => {
        await aside(org);
        return storedRow(db(), org, { counterpartyTaxId: null });
      },
    ],
  ];

  it.each(REASONS)(
    "TX-1 a purchase possible_duplicate of reason %s stores it and prints its sentence first",
    async (reason, build) => {
      const org = await newOrg();
      const row = await build(org);
      expect((await settle(org, row)).kind).toBe("flagged");
      const flag = await flagOf(row);
      expect(flag.kind).toBe("possible_duplicate");
      expect(flag.detailJson).toMatchObject({ reason });
      const [view] = await views(org);
      expect(linesOf(view)[0]).toBe(sentence(reason));
    },
  );

  it("TX-7 a several card is never empty, with or without candidates stored", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    await seedFlag(db(), org, {
      kind: "possible_duplicate",
      inboxItemId: row.id,
      detailJson: { documentAmount: "124.00", reason: "several" },
    });
    const [view] = await views(org);
    expect(linesOf(view)).toEqual([sentence("several")]);
  });

  describe("TX-2 several", () => {
    const seedFour = async (org: string, count: number) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const e = await seedBill(db(), org, {
          total: String(130 + i) + ".00",
          expenseDate: "2026-03-1" + (i % 9),
        });
        ids.push(e.id);
      }
      return ids;
    };

    it("stores one entry per candidate with its own differences and prints one line each", async () => {
      const org = await newOrg();
      await seedFour(org, 2);
      const row = await storedRow(db(), org, { amount: "140.00" });
      expect((await settle(org, row)).kind).toBe("flagged");
      const flag = await flagOf(row);
      const detail = flag.detailJson as {
        candidates: { type: string; id: string; differences: unknown[] }[];
      };
      expect(detail.candidates).toHaveLength(2);
      expect(detail.candidates[0].differences).toEqual(
        expect.arrayContaining([
          { field: "amount", ours: "130.00", theirs: "140.00" },
        ]),
      );
      const [view] = await views(org);
      const lines = linesOf(view);
      expect(lines[0]).toBe(sentence("several"));
      const candidateLines = lines.filter((l) => / - Amount: yours/.test(l));
      expect(candidateLines).toHaveLength(2);
      expect(candidateLines[0]).toMatch(/^TPY12 · 2026-03-10 · .*130/);
      expect(candidateLines[1]).toMatch(/^TPY12 · 2026-03-11 · .*131/);
    });

    it("prints five candidates and 'and 1 more' for six", async () => {
      const org = await newOrg();
      await seedFour(org, 6);
      const row = await storedRow(db(), org, { amount: "140.00" });
      await settle(org, row);
      const [view] = await views(org);
      const lines = linesOf(view);
      expect(lines.filter((l) => l.startsWith("TPY12 ·"))).toHaveLength(5);
      expect(lines.at(-1)).toBe("and 1 more");
    });
  });

  it("TX-6 F4: a sale with another client tax ID shows both IDs whole", async () => {
    const org = await newOrg();
    await seedInvoice(db(), org);
    const row = await saleRow(db(), org, { counterpartyTaxId: "111222333" });
    await settleSale(org, row, {} as never);
    const [view] = await views(org);
    expect(linesOf(view)).toContain(
      "Contact: yours 987654321, source 111222333",
    );
  });

  it("TX-6 F4: a purchase with a tax ID missing shows the other side", async () => {
    const org = await newOrg();
    await aside(org);
    const row = await storedRow(db(), org, { counterpartyTaxId: null });
    await settle(org, row);
    const [view] = await views(org);
    expect(linesOf(view)).toContain("Contact: yours 123456789, source -");
  });

  it("a mail file with no currency stated shows no currency", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org, {
      source: "mailbox",
      currency: null,
    });
    await seedFlag(db(), org, {
      kind: "possible_duplicate",
      inboxItemId: row.id,
      detailJson: { documentAmount: "124.00", reason: "number_missing" },
    });
    const [view] = await views(org);
    expect(view.currency).toBeNull();
    expect(view.documentCurrency).toBeNull();
  });

  it("C keeps 50 candidates, stores how many fit, and the card counts the rest", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    await createFlag(dbHolder.current, org, "possible_duplicate", null, {
      id: row.id,
      amount: "124.00",
      reason: "several",
      candidates: Array.from({ length: 60 }, () => ({
        type: "expense" as const,
        id: randomUUID(),
        differences: [],
      })),
    });
    const [view] = await views(org);
    expect(view.flagDetail?.candidates).toHaveLength(50);
    expect(view.flagDetail?.candidateCount).toBe(60);
    expect(view.candidatesCut).toBe(10);
    expect(linesOf(view).at(-1)).toBe("and 10 more");
  });

  it("a number difference shows the numbers as written, not the matching form", async () => {
    const org = await newOrg();
    await aside(org, { supplierInvoiceNumber: "0012" });
    const row = await storedRow(db(), org, {
      documentNumber: "G 12",
      documentNumberNormalized: "G12",
      bareNumber: "12",
    });
    await settle(org, row);
    const [view] = await views(org);
    expect(linesOf(view)).toContain("Number: yours 0012, source G 12");
  });
});
