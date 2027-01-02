import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents } from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  applyTransition,
  assertPeriodOpen,
  createDocument,
  PeriodClosedError,
  restoreDocument,
  updateDocument,
  softDeleteDocument,
} from "@/lib/books";
import {
  addLine,
  asApp,
  closePeriod,
  createContact,
  createDocument as fixture,
  createDraftInvoice,
  createOrg,
  editDocument,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  await closePeriod(db, orgA, "2026-01-01", "2026-03-31");
  await closePeriod(db, orgA, "2025-01-01", "2025-12-31", false);
  await closePeriod(db, orgB, "2026-04-01", "2026-06-30");
});
afterAll(async () => {
  await teardown();
});

describe("assertPeriodOpen", () => {
  it.each([
    ["first day of a closed period", ["2026-01-01"], true],
    ["last day of a closed period", ["2026-03-31"], true],
    ["day after the period", ["2026-04-01"], false],
    ["day before the period", ["2025-12-31"], false],
    ["a reopened period", ["2025-06-01"], false],
    ["one closed date among open ones", ["2026-05-01", "2026-02-01"], true],
    ["no dates", [], false],
    ["only empty dates", [null, undefined], false],
    ["another organisation's closed period", ["2026-05-01"], false],
  ])("%s", async (_name, dates, refused) => {
    const run = asApp(db, orgA, (tx) =>
      assertPeriodOpen(tx, orgA, dates as (string | null)[]),
    );
    if (refused) await expect(run).rejects.toBeInstanceOf(PeriodClosedError);
    else await expect(run).resolves.toBeUndefined();
  });

  it("names the date and the period", async () => {
    const err = await asApp(db, orgA, (tx) =>
      assertPeriodOpen(tx, orgA, ["2026-05-01", "2026-02-01"]),
    ).catch((e: unknown) => e as PeriodClosedError);
    expect(err).toMatchObject({
      date: "2026-02-01",
      startsOn: "2026-01-01",
      endsOn: "2026-03-31",
    });
  });
});

describe("an edit of a bill in a closed period", () => {
  const content = { mode: "computed" as const, lines: [] };

  it("refuses a document dated inside it and an edit moving into it", async () => {
    const inside = await fixture(db, orgA, "bill", {
      issueDate: "2026-03-31",
    });
    await expect(
      asApp(db, orgA, (tx) =>
        editDocument(tx, { orgId: orgA, documentId: inside, content }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);

    const open = await fixture(db, orgA, "bill", {
      issueDate: "2026-04-01",
    });
    await expect(
      asApp(db, orgA, (tx) =>
        editDocument(tx, {
          orgId: orgA,
          documentId: open,
          changes: { issueDate: "2026-03-31" },
          content,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    await expect(
      asApp(db, orgA, (tx) =>
        editDocument(tx, {
          orgId: orgA,
          documentId: open,
          changes: { issueDate: "2026-04-02" },
          content: {
            mode: "computed",
            lines: [
              { name: "A", quantity: "1", unitPrice: "10.00", taxes: [] },
            ],
          },
        }),
      ),
    ).resolves.toBeDefined();
  });
});

describe("R-5: a closed period guards booked or issued records and issuing", () => {
  const inside = "2026-03-15";
  const content = {
    mode: "computed" as const,
    lines: [{ name: "x", quantity: "1", unitPrice: "10.00", taxes: [] }],
  };
  const act = (documentId: string, action: string) =>
    asApp(db, orgA, (tx) =>
      applyTransition(tx, { orgId: orgA, documentId, action }),
    );

  it("lets a draft inside the period be created, saved, moved, re-dated and deleted", async () => {
    const contactId = await createContact(db, orgA);
    const { id } = await asApp(db, orgA, (tx) =>
      createDocument(tx, {
        orgId: orgA,
        kind: "invoice",
        origin: "manual",
        contactId,
        issueDate: inside,
        currencyCode: "EUR",
        exchangeRate: "1",
        content,
      }),
    );
    await asApp(db, orgA, (tx) =>
      updateDocument(tx, { orgId: orgA, documentId: id, changes: {}, content }),
    );
    await asApp(db, orgA, (tx) =>
      updateDocument(tx, {
        orgId: orgA,
        documentId: id,
        changes: { issueDate: "2026-02-01" },
        content,
      }),
    );
    await asApp(db, orgA, (tx) =>
      softDeleteDocument(tx, { orgId: orgA, documentId: id }),
    );
    await asApp(db, orgA, (tx) =>
      restoreDocument(tx, { orgId: orgA, documentId: id }),
    );
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    expect(row).toMatchObject({ issueDate: "2026-02-01", deletedAt: null });
  });

  it("refuses issuing a draft dated inside, by issue and by send", async () => {
    for (const action of ["issue", "send"]) {
      const id = await createDraftInvoice(db, orgA, { issueDate: inside });
      await addLine(db, orgA, id);
      await expect(act(id, action)).rejects.toBeInstanceOf(PeriodClosedError);
    }
  });

  it("refuses to create an issued or booked record, to save a booked bill and to void issued records", async () => {
    const contactId = await createContact(db, orgA);
    await expect(
      asApp(db, orgA, (tx) =>
        createDocument(tx, {
          orgId: orgA,
          kind: "bill",
          origin: "manual",
          number: "S-C",
          issueDate: inside,
          currencyCode: "EUR",
          exchangeRate: "1",
          content,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    await expect(
      asApp(db, orgA, (tx) =>
        createDocument(tx, {
          orgId: orgA,
          kind: "invoice",
          origin: "import",
          status: "issued",
          number: "OLD-C",
          contactId,
          issueDate: inside,
          currencyCode: "EUR",
          exchangeRate: "1",
          content,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    const bill = await fixture(db, orgA, "bill", { issueDate: inside });
    await expect(
      asApp(db, orgA, (tx) =>
        editDocument(tx, { orgId: orgA, documentId: bill, content }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    await expect(act(bill, "void")).rejects.toBeInstanceOf(PeriodClosedError);
    const invoice = await fixture(db, orgA, "invoice", { issueDate: inside });
    await expect(act(invoice, "void")).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
  });

  it("does not block resending an issued invoice or a quote's send and accept", async () => {
    const invoice = await fixture(db, orgA, "invoice", { issueDate: inside });
    await expect(act(invoice, "send")).resolves.toMatchObject({
      status: "issued",
    });
    const quote = await fixture(db, orgA, "quote", { issueDate: inside });
    await act(quote, "send");
    await expect(act(quote, "accept")).resolves.toMatchObject({
      status: "accepted",
    });
  });
});
