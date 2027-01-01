import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  countryIntegrationSubmissions as submissions,
  documentLinks,
} from "@opentab/db/schema";
import { searchDocuments, type SearchInput } from "@/lib/books";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

// Today is 2026-12-25. Each name is the figure of the case: payable / paid.
const TODAY = "2026-12-25";

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: string;
let b: string;
const id: Record<string, string> = {};

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await createOrg(db);
  b = await createOrg(db);
  const mk = async (
    name: string,
    over: Parameters<typeof createDocument>[3],
    org = a,
  ) => (id[name] = await createDocument(db, org, "invoice", over));
  await mk("draft", { status: "draft", number: null });
  await mk("dueToday", { dueDate: "2026-12-25" });
  await mk("noDue", {});
  await mk("future", { dueDate: "2026-12-26" });
  await mk("partly", {
    payable: "124.00",
    paidTotal: "24.00",
    dueDate: "2027-01-05",
  });
  await mk("usd", {
    payable: "50.00",
    currencyCode: "USD",
    exchangeRate: "0.920000",
    dueDate: "2026-12-31",
  });
  await mk("late", {
    payable: "100.00",
    paidTotal: "99.99",
    dueDate: "2026-12-24",
  });
  await mk("settled", { paidTotal: "100.00", dueDate: "2026-12-24" });
  await mk("credited", { dueDate: "2026-12-24" });
  await mk("paid", { paidTotal: "100.00", dueDate: "2026-12-30" });
  await mk("zero", { payable: "0.00", dueDate: "2026-12-24" });
  await mk("void", { status: "void", dueDate: "2026-12-24" });
  const credit = await createDocument(db, a, "credit_note", {
    payable: "100.00",
  });
  await db.insert(documentLinks).values({
    orgId: a,
    type: "credits",
    fromDocumentId: credit,
    toDocumentId: id.credited,
    amount: "100.00",
  });
  // Another organisation: an overdue and a paid invoice, one with a confirmed copy.
  await mk("theirsLate", { dueDate: "2026-12-01" }, b);
  await mk("theirsPaid", { paidTotal: "100.00" }, b);
});
afterAll(() => teardown());

const find = (input: Partial<SearchInput>, org = a) =>
  asApp(db, org, (tx) =>
    searchDocuments(tx, {
      orgId: org,
      kinds: ["invoice"],
      today: TODAY,
      ...input,
    }),
  );
const names = async (input: Partial<SearchInput>, org = a) => {
  const byId = Object.fromEntries(Object.entries(id).map(([k, v]) => [v, k]));
  return (await find(input, org)).rows.map((r) => byId[r.doc.id]).sort();
};

describe("views", () => {
  it("open: something left, not overdue; a due date of today is not overdue", async () => {
    expect(await names({ view: "open" })).toEqual(
      ["dueToday", "future", "noDue", "partly", "usd"].sort(),
    );
  });

  it("overdue: 0.01 left and due yesterday; paid, credited, zero and void ones are not", async () => {
    expect(await names({ view: "overdue" })).toEqual(["late"]);
  });

  it("paid: a payment was made and nothing is left; zero total and credit are not paid", async () => {
    expect(await names({ view: "paid" })).toEqual(["paid", "settled"]);
  });

  it("draft, and a view on a kind that takes no payments finds nothing", async () => {
    expect(await names({ view: "draft" })).toEqual(["draft"]);
    const credit = await asApp(db, a, (tx) =>
      searchDocuments(tx, {
        orgId: a,
        kinds: ["credit_note"],
        view: "open",
        today: TODAY,
      }),
    );
    expect(credit.total).toBe(0);
  });

  it("totals are the count of the whole view, not of the page", async () => {
    const page = await find({ view: "open", limit: 2 });
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(5);
    expect((await find({ view: "overdue" })).total).toBe(1);
  });

  it("open and overdue need the organisation's day; a view combines with the other filters", async () => {
    await expect(
      find({ view: "open", today: undefined }),
    ).rejects.toMatchObject({ code: "today_required" });
    await expect(
      find({ view: "overdue", today: "25.12.2026" }),
    ).rejects.toMatchObject({ code: "today_required" });
    expect(await names({ view: "paid", today: undefined })).toEqual([
      "paid",
      "settled",
    ]);
    expect(
      await names({ view: "open", from: "2026-02-10", status: "void" }),
    ).toEqual([]);
  });

  it("different currencies keep their own amounts; nothing is summed", async () => {
    const rows = (await find({ view: "open" })).rows;
    const usd = rows.find((r) => r.doc.id === id.usd)!;
    expect(usd.doc.currencyCode).toBe("USD");
    expect(usd.balance?.openBalance).toBe("50.00");
    expect(rows.find((r) => r.doc.id === id.noDue)!.balance?.openBalance).toBe(
      "100.00",
    );
    expect(Object.keys(await find({ view: "open" })).sort()).toEqual([
      "nextCursor",
      "rows",
      "total",
    ]);
  });

  it("another organisation never shows up, and sees only its own", async () => {
    expect(await names({ view: "overdue" }, b)).toEqual(["theirsLate"]);
    expect(await names({ view: "paid" }, b)).toEqual(["theirsPaid"]);
    const asOwner = await searchDocuments(db as never, {
      orgId: b,
      kinds: ["invoice"],
      view: "overdue",
      today: TODAY,
    });
    expect(asOwner.rows.map((r) => r.doc.id)).toEqual([id.theirsLate]);
  });
});

describe("pages", () => {
  it("offset and cursor walk the same order, every row once, ties by id", async () => {
    const whole = (await find({})).rows.map((r) => r.doc.id);
    expect(whole).toHaveLength(12);
    const byOffset: string[] = [];
    for (let offset = 0; offset < 12; offset += 5) {
      byOffset.push(
        ...(await find({ limit: 5, offset })).rows.map((r) => r.doc.id),
      );
    }
    expect(byOffset).toEqual(whole);
    const byCursor: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await find({ limit: 5, cursor });
      byCursor.push(...p.rows.map((r) => r.doc.id));
      cursor = p.nextCursor ?? undefined;
    } while (cursor);
    expect(byCursor).toEqual(whole);
    // nextCursor is set on an offset page too: it continues where the page ended.
    expect((await find({ limit: 5, offset: 5 })).nextCursor).not.toBeNull();
  });

  it("an offset past the end is an empty page with the real total; offset with a cursor is refused", async () => {
    const past = await find({ offset: 50 });
    expect(past.rows).toEqual([]);
    expect(past.total).toBe(12);
    const { nextCursor } = await find({ limit: 2 });
    await expect(
      find({ offset: 2, cursor: nextCursor! }),
    ).rejects.toMatchObject({ code: "bad_cursor" });
    expect(
      (await find({ offset: 0, cursor: nextCursor! })).rows,
    ).not.toHaveLength(0);
  });
});

describe("copyStatus", () => {
  const add = (
    doc: string,
    status: number,
    attemptCount: number,
    at: string,
    org = a,
  ) =>
    db.insert(submissions).values({
      orgId: org,
      countryCode: "GR",
      kind: "stub",
      documentId: doc,
      status,
      attemptCount,
      createdAt: new Date(at),
    });
  const copy = async (name: string) =>
    (await find({})).rows.find((r) => r.doc.id === id[name])!.copyStatus;

  it("none sent is null; the newest real attempt counts; a refused pre-check is no attempt; a confirmed copy wins", async () => {
    expect(await copy("noDue")).toBeNull();
    await add(id.dueToday, STATUS.FAILED, 1, "2026-12-01T10:00:00Z");
    await add(id.dueToday, STATUS.PENDING, 0, "2026-12-02T10:00:00Z");
    expect(await copy("dueToday")).toBe(STATUS.PENDING);
    // A pre-check that failed later (no attempt made) hides nothing.
    await add(id.dueToday, STATUS.FAILED, 0, "2026-12-03T10:00:00Z");
    expect(await copy("dueToday")).toBe(STATUS.PENDING);
    await add(id.future, STATUS.CONFIRMED, 1, "2026-12-01T10:00:00Z");
    await add(id.future, STATUS.FAILED, 1, "2026-12-05T10:00:00Z");
    expect(await copy("future")).toBe(STATUS.CONFIRMED);
    // Only the other organisation's copy: ours stays null.
    await add(id.theirsLate, STATUS.CONFIRMED, 1, "2026-12-01T10:00:00Z", b);
    expect(
      (await find({}, b)).rows.find((r) => r.doc.id === id.theirsLate)!
        .copyStatus,
    ).toBe(STATUS.CONFIRMED);
    expect(await copy("partly")).toBeNull();
  });
});
