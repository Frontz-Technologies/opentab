import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));

import { createDocument, updateDocument, applyTransition } from "@/lib/books";
import { BillRefused, writeBill } from "@/lib/import/bills/write";
import { loadContactIndex } from "@/lib/import/sales/contacts";
import { cancelledBefore } from "@/lib/inbox/cancelled-before";
import { sameBills } from "@/lib/capabilities/areas/documents/same-bill";

/** Greek and Latin look-alikes, zeros, series, separators and empty numbers. */
const STORED = [
  "TPY 12",
  "ΤΠΥ 013",
  "A-001/0002",
  "1/14",
  "INV 0007",
  "-",
  null,
];
const PROBES = [
  "tpy-12",
  "ΤΠΥ 12",
  "TPY13",
  "A1/2",
  "A12",
  "11/4",
  "1-14",
  "inv7",
  "INV 70",
  "000",
  "-",
  "OTHER-ORG 5",
];
/** The stored numbers each probe matches as the same bill. */
const SAME: Record<string, string[]> = {
  "tpy-12": ["TPY 12"],
  "ΤΠΥ 12": ["TPY 12"],
  TPY13: ["ΤΠΥ 013"],
  "A1/2": ["A-001/0002"],
  A12: ["A-001/0002"],
  "11/4": [],
  "1-14": ["1/14"],
  inv7: ["INV 0007"],
  "INV 70": [],
  "000": [],
  "-": [],
  "OTHER-ORG 5": [],
};

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  org = await seedOrg(db, "keys");
  const other = await seedOrg(db, "keys-other");
  for (const [i, supplierInvoiceNumber] of STORED.entries()) {
    // A total of its own each, so a match names one stored bill.
    await seedBill(db, org, {
      supplierInvoiceNumber,
      contactVatNumber: null,
      total: `${100 + i}.00`,
      taxAmount: "0.00",
      expenseDate: day(i + 1),
    });
  }
  await seedBill(db, other, {
    supplierInvoiceNumber: "OTHER-ORG 5",
    contactVatNumber: null,
    total: "100.00",
    taxAmount: "0.00",
    expenseDate: day(1),
  });
});

afterAll(async () => {
  await teardown();
});

const totalAt = (i: number) => `${100 + i}.00`;

/** Whether an import of this row finds the bill already there; nothing is kept. */
async function importSays(number: string, i: number) {
  const rollback = new Error("rollback");
  let result = "";
  await db
    .transaction(async (tx) => {
      result = await writeBill(
        tx as unknown as Db,
        org,
        {
          supplierName: "Typed supplier",
          supplierInvoiceNumber: number,
          expenseDate: day(i + 1),
          total: totalAt(i),
          taxAmount: "0",
          currencyCode: "EUR",
          __exchangeRate: "1",
        } as never,
        `probe-${number}-${i}`,
        await loadContactIndex(tx as unknown as Db, org),
      );
      throw rollback;
    })
    .catch((e) => {
      if (e instanceof BillRefused) result = e.key;
      else if (e !== rollback) throw e;
    });
  return result;
}

describe("matching by the stored number key", () => {
  it("imports find exactly the bills of the same number", async () => {
    for (const probe of PROBES) {
      const found: (string | null)[] = [];
      for (const [i, stored] of STORED.entries()) {
        if ((await importSays(probe, i)) === "errorBillThere")
          found.push(stored);
      }
      expect({ probe, found }).toEqual({ probe, found: SAME[probe] });
    }
  });

  it("warns about the same number and name of this organisation only", async () => {
    const warned = async (number: string) =>
      (
        await sameBills(db as unknown as Db, org, {
          number,
          counterpartyName: "Typed supplier",
          issueDate: "2027-06-01",
          currencyCode: "EUR",
          lines: [],
        })
      )
        ?.split("; ")
        .map((line) => line.split(" · ")[0]) ?? [];
    expect(await warned("ΤΠΥ 12")).toEqual(["TPY 12"]);
    expect(await warned("TPY13")).toEqual(["ΤΠΥ 013"]);
    expect(await warned("A1/2")).toEqual(["A-001/0002"]);
    // The warning reads the key alone, so other parts still warn; none is none.
    expect(await warned("11/4")).toEqual(["1/14"]);
    expect(await warned("000")).toEqual(["-"]);
    expect(await warned("OTHER-ORG 5")).toEqual([]);
  });

  it("knows a cancelled bill by number, and by date where either has none", async () => {
    await db
      .update(documents)
      .set({ status: "void", voidedAt: new Date() })
      .where(eq(documents.orgId, org));
    const cancelled = (number: string | null, i: number, date = day(i + 1)) =>
      cancelledBefore(
        db as unknown as Db,
        {
          orgId: org,
          kind: "bill",
          counterpartyName: "Typed supplier",
          number,
          issueDate: date,
          content: {
            mode: "recorded",
            lines: [
              {
                name: "Item",
                quantity: "1",
                unitPrice: totalAt(i),
                netAmount: totalAt(i),
                taxes: [],
              },
            ],
          },
        } as never,
      );
    for (const probe of PROBES) {
      for (const [i, stored] of STORED.entries()) {
        // "-" has no key and null no number: the date decides.
        const numberless = stored === "-" || stored === null;
        const expected =
          numberless || probe === "-" || probe === "000"
            ? true
            : SAME[probe]!.includes(stored);
        expect([probe, stored, await cancelled(probe, i)]).toEqual([
          probe,
          stored,
          expected,
        ]);
        expect(await cancelled(probe, i, "2027-06-01")).toBe(
          SAME[probe]!.includes(stored ?? ""),
        );
      }
    }
  });
});

describe("every writer of a number stores its key", () => {
  const keyOf = async (id: string) =>
    (
      await db
        .select({ number: documents.number, key: documents.numberKey })
        .from(documents)
        .where(eq(documents.id, id))
    )[0];

  it("on create, on an edit and on issue", async () => {
    const writer = await seedOrg(db, "keys-writer");
    const bill = await seedBill(db, writer, {
      supplierInvoiceNumber: "ΤΠΥ 001",
    });
    expect(await keyOf(bill.id)).toEqual({ number: "ΤΠΥ 001", key: "TPY1" });

    await db.transaction((tx) =>
      updateDocument(tx as unknown as Db, {
        orgId: writer,
        documentId: bill.id,
        changes: { number: "B-02" },
      }),
    );
    expect(await keyOf(bill.id)).toEqual({ number: "B-02", key: "B2" });
    await db.transaction((tx) =>
      updateDocument(tx as unknown as Db, {
        orgId: writer,
        documentId: bill.id,
        changes: { number: null },
      }),
    );
    expect(await keyOf(bill.id)).toEqual({ number: null, key: null });

    const [client] = await db
      .insert(contacts)
      .values({ orgId: writer, type: "client", displayName: "Client" })
      .returning({ id: contacts.id });
    const draft = await db.transaction((tx) =>
      createDocument(tx as unknown as Db, {
        orgId: writer,
        kind: "invoice",
        origin: "manual",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        contactId: client!.id,
        content: {
          mode: "computed",
          lines: [{ name: "Item", quantity: "1", unitPrice: "10", taxes: [] }],
        },
      }),
    );
    expect(await keyOf(draft.id)).toEqual({ number: null, key: null });
    const issued = await db.transaction((tx) =>
      applyTransition(tx as unknown as Db, {
        orgId: writer,
        documentId: draft.id,
        action: "issue",
      }),
    );
    const stored = await keyOf(draft.id);
    expect(stored.number).toBe(issued.number);
    expect(stored.key).toBeTruthy();
  });
});
