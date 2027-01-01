import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documents, inboxItems } from "@opentab/db/schema";
import { seedInvoice, seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  identityFromFields,
  READ_STATE,
  reconcileDocument,
  saveIncompleteReading,
  stageSourceFile,
  type DocumentIdentity,
} from "@/lib/inbox";
import { identityOfBill } from "@/lib/inbox/bill-candidates";
import { sameTaxId } from "@/lib/inbox/normalize-number";
import { orgScope } from "./helpers/org-scope";

// "None stated" and "stated but unreadable" stay different states from the
// first reading to the stored text: an unreadable ID never links a document
// to one without a tax ID. Each case fails when a reader swaps `documentTaxIdKey`
// for `normalizeTaxId`, which turns the text into "none".

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
let slug = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  orgA = await seedOrg(db(), "tax-key-a");
  orgB = await seedOrg(db(), "tax-key-b");
});
afterAll(async () => {
  await teardown();
});

const sale = (partyTaxId: string): DocumentIdentity => ({
  direction: "sale",
  docType: "invoice",
  partyTaxId,
  partyName: "Fictional Client",
  number: "A40",
  bareNumber: "40",
  issueDate: "2026-03-10",
  currency: "EUR",
  amount: "124.00",
  bookedVat: "24.00",
});

describe("reconcileDocument keeps unreadable tax IDs apart from none", () => {
  const cases: Array<{
    name: string;
    arriving: () => DocumentIdentity;
    invoiceTaxId: string | null;
    links: boolean;
  }> = [
    {
      name: "arriving n/a (raw) against an invoice without a tax ID",
      arriving: () => sale("n/a"),
      invoiceTaxId: null,
      links: false,
    },
    {
      name: "arriving none against an invoice whose stored ID is n/a",
      arriving: () => sale(""),
      invoiceTaxId: "n/a",
      links: false,
    },
    {
      name: "arriving n/a built from form fields against no tax ID",
      arriving: () =>
        identityFromFields(
          {
            direction: "sale",
            docType: "invoice",
            partyTaxId: "n/a",
            number: "A 0040",
            amount: "124.00",
            bookedVat: "24.00",
            currency: "EUR",
            issueDate: "2026-03-10",
          },
          "GR",
        ),
      invoiceTaxId: null,
      links: false,
    },
    {
      name: "control: none against none",
      arriving: () => sale(""),
      invoiceTaxId: null,
      links: true,
    },
  ];

  it.each(cases)("$name", async ({ arriving, invoiceTaxId, links }) => {
    const a = await seedOrg(db(), `tax-key-a-${++slug}`);
    const b = await seedOrg(db(), `tax-key-b-${slug}`);
    const mine = await seedInvoice(db(), a, {
      counterpartyTaxId: invoiceTaxId,
    });
    // The same invoice in another organisation is never a candidate.
    const theirs = await seedInvoice(db(), b, {
      counterpartyTaxId: invoiceTaxId,
    });
    const decision = await reconcileDocument(db(), a, arriving());
    expect(JSON.stringify(decision)).not.toContain(theirs.id);
    if (links) {
      expect(decision).toMatchObject({
        kind: "link",
        target: { type: "invoice", id: mine.id },
      });
    } else {
      expect(decision.kind).not.toBe("link");
    }
  });
});

describe("the identity of a bill keeps an unreadable tax ID", () => {
  it("is not the same party as none, in either organisation", async () => {
    for (const org of [orgA, orgB]) {
      const e = await seedBill(db(), org, { contactVatNumber: "n/a" });
      const [row] = await db()
        .select()
        .from(documents)
        .where(eq(documents.id, e.id));
      const key = identityOfBill(row, "GR").partyTaxId;
      expect(key).toBe("n/a");
      expect(sameTaxId(key, "")).toBe(false);
    }
  });
});

describe("the stored text of a reading", () => {
  const buffer = Buffer.from("%PDF-1.7 a supplier bill");
  const sha = createHash("sha256").update(buffer).digest("hex");

  const stage = async (org: string, ref: string) => {
    const staged = await stageSourceFile(orgScope(db(), org), org, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `${ref}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    return staged.inboxItemId;
  };
  const taxIdOf = async (org: string, id: string) => {
    const [row] = await db()
      .select({ t: inboxItems.counterpartyTaxId })
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    expect(row).toBeDefined();
    expect(org).toBeTruthy();
    return row.t;
  };

  it("a completed reading stores the text, not an empty key", async () => {
    const id = await stage(orgA, "mail-complete");
    await completeSourceRecord(orgA, id, {
      kind: "invoice",
      amount: "124.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "TPY 0012",
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "n/a",
    });
    expect(await taxIdOf(orgA, id)).toBe("n/a");
  });

  it("an incomplete reading stores the text, not an empty key", async () => {
    const id = await stage(orgB, "mail-incomplete");
    const saved = await orgScope(
      db(),
      orgB,
    )((tx) =>
      saveIncompleteReading(tx, orgB, id, { counterpartyTaxId: "n/a" }, [
        READ_STATE.PENDING,
      ]),
    );
    expect(saved).toBe(true);
    expect(await taxIdOf(orgB, id)).toBe("n/a");
  });
});
