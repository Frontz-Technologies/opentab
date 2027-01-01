/**
 * "Same document" on two bills a person paid by hand voids one of the two
 * payments: the card says which, and the merge waits for a confirmation. Both
 * bills are net 100.00 at 24%, payable 124.00, paid on 10 and 15 March.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { documentFlags, documents, payments } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import enMessages from "../messages/en.json";
import { describeExceptions, listExceptions } from "./helpers/inbox-readers";
import { mergedPaymentsText } from "@/app/(app)/documents/todo-list";

import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { setSharedDb } from "./helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "./helpers/capability-fixtures";
import { resolveFlag } from "./helpers/inbox-writers";

const { pairCheck } = vi.hoisted(() => ({ pairCheck: vi.fn() }));
vi.mock("@/lib/books", async (original) => {
  const books = await original<typeof import("@/lib/books")>();
  pairCheck.mockImplementation(books.typedPaymentAMergeVoids);
  return { ...books, typedPaymentAMergeVoids: pairCheck };
});
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
  getFormatter: vi.fn(),
}));
vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));
vi.mock("@/lib/inbox/lock", async (original) => ({
  ...(await original<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        held.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});
vi.mock("@/lib/business-lookup/orchestrator", () => ({
  lookupCompany: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  isCurrencySupported: () => true,
  getFxRate: vi.fn(async () => ({ kind: "Miss" })),
}));

const execute = createExecutor(
  defineRegistry(
    [...documentArea.entities],
    KINDS.flatMap((k) =>
      documentKindCapabilities(k, { surfaces: ["web"] }),
    ) as never,
  ),
);

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(payments).where(eq(payments.orgId, ORG));
  await db.delete(documentFlags).where(eq(documentFlags.orgId, ORG));
  await db.delete(documents).where(eq(documents.orgId, ORG));
});

const paidBill = async (
  issueDate: string,
  number: string | undefined,
  paidOn: string | null,
) => {
  const made = await execute(
    "create_bill",
    {
      issueDate,
      currencyCode: "EUR",
      counterpartyName: "Supplier SA",
      ...(number && { number }),
      ...(paidOn && { paidOn }),
      lines: [
        {
          name: "Goods",
          quantity: "1",
          unitPrice: "100.00",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    },
    ctxFor(db),
  );
  expect(made).toMatchObject({ ok: true });
};

const confirmedOf = (view: Awaited<ReturnType<typeof card>>) => ({
  staysId: view.related!.payments!.stays.id,
  goesId: view.related!.payments!.goes.id,
});

const card = async () => {
  const views = await describeExceptions(ORG, await listExceptions(ORG));
  return views.find((v) => v.flagKind === "suggested_match")!;
};

const live = async () =>
  (await db.select().from(payments).where(eq(payments.orgId, ORG))).filter(
    (p) => !p.voidedAt,
  );

const documentsText = enMessages.documents as unknown as Record<
  string,
  Record<string, string>
>;
const t = ((key: string, vars: Record<string, unknown> = {}) => {
  const [group, name] = key.split(".");
  return documentsText[group][name].replace(/\{(\w+)\}/g, (_m, n) =>
    String(vars[n]),
  );
}) as Parameters<typeof mergedPaymentsText>[0];
const fmt = { numberFormat: undefined, day: (d: string | null) => d };

describe("Same document on two bills with a payment typed by hand each", () => {
  beforeEach(async () => {
    await paidBill("2026-03-09", undefined, "2026-03-10");
    await paidBill("2026-03-09", "PT-1", "2026-03-15");
  });

  it("the card names the payment that stays and the one that goes", async () => {
    const view = await card();

    expect(view.related?.payments).toMatchObject({
      stays: { amount: "124.00", day: "2026-03-10" },
      goes: { amount: "124.00", day: "2026-03-15" },
    });
    expect(mergedPaymentsText(t, view, fmt)).toBe(
      "Same document keeps the payment of €124,00 on 2026-03-10 (method not stated) and voids the payment of €124,00 on 2026-03-15 (method not stated).",
    );
  });

  it("merges nothing until the payment that goes is confirmed", async () => {
    const { flagId } = await card();

    expect(await resolveFlag(ORG, flagId!, "same_document")).toEqual({
      kind: "payments_changed",
    });
    expect(await live()).toHaveLength(2);
  });

  it("confirmed, the 10 March payment stays and the 15 March one is voided", async () => {
    const view = await card();

    expect(
      await resolveFlag(ORG, view.flagId!, "same_document", undefined, {
        confirmed: confirmedOf(view),
      }),
    ).toEqual({ kind: "resolved" });
    expect((await live()).map((p) => p.paidOn)).toEqual(["2026-03-10"]);
  });

  it("refuses when the payment that stays moved after the card was read", async () => {
    const view = await card();
    const [older] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.orgId, ORG), isNull(documents.number)));
    expect(
      await execute(
        "update_bill",
        { id: older.id, paidOn: "2026-04-01" },
        ctxFor(db),
      ),
    ).toMatchObject({ ok: true });

    expect(
      await resolveFlag(ORG, view.flagId!, "same_document", undefined, {
        confirmed: confirmedOf(view),
      }),
    ).toEqual({ kind: "payments_changed" });
    expect((await live()).map((p) => p.paidOn).sort()).toEqual([
      "2026-03-15",
      "2026-04-01",
    ]);
  });
});

it("one payment typed by hand needs no confirmation: nothing of a person's goes", async () => {
  await paidBill("2026-03-09", undefined, null);
  await paidBill("2026-03-09", "PT-1", "2026-03-15");
  pairCheck.mockClear();
  const view = await card();

  expect(view.related?.payments).toBeUndefined();
  // No pair can lose a typed payment, so none is read on its own.
  expect(pairCheck).not.toHaveBeenCalled();
  expect(await resolveFlag(ORG, view.flagId!, "same_document")).toEqual({
    kind: "resolved",
  });
  expect((await live()).map((p) => p.paidOn)).toEqual(["2026-03-15"]);
});
