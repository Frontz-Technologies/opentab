import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentSeries } from "@opentab/db/schema";
import { allocateNumber } from "@/lib/books/numbering";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const next = (orgId: string, kind: Parameters<typeof allocateNumber>[2]) =>
  asApp(db, orgId, (tx) => allocateNumber(tx, orgId, kind));

const pad = (n: number) => `INV-${String(n).padStart(4, "0")}`;
const numberOf = (org: string, seriesId?: string, date?: string) =>
  asApp(db, org, (tx) =>
    allocateNumber(tx, org, "invoice", seriesId, date),
  ).then((r) => r.number);
/** Numbers as the myDATA sync stores them: series, a space, the aa. */
const external = (org: string, numbers: string[], over = {}) =>
  Promise.all(
    numbers.map((number) =>
      createDocument(db, org, "invoice", {
        number,
        issuer: "external",
        origin: "integration",
        integration: "mydata",
        ...over,
      }),
    ),
  );
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("allocateNumber", () => {
  it("creates the default series on first use and counts up", async () => {
    expect((await next(orgA, "invoice")).number).toBe("INV-0001");
    expect((await next(orgA, "invoice")).number).toBe("INV-0002");
  });

  it.each([
    ["credit_note", "CN-0001"],
    ["debit_note", "DN-0001"],
    ["proforma", "PF-0001"],
    ["quote", "QTE-0001"],
  ] as const)("uses the %s default prefix", async (kind, expected) => {
    expect((await next(orgA, kind)).number).toBe(expected);
  });

  it("counts per organisation", async () => {
    expect((await next(orgB, "invoice")).number).toBe("INV-0001");
  });

  it("uses a chosen series and its format", async () => {
    const [series] = await db
      .insert(documentSeries)
      .values({
        orgId: orgA,
        kind: "invoice",
        prefix: "B-",
        nextNumber: 41,
        digitCount: 3,
      })
      .returning();
    const got = await asApp(db, orgA, (tx) =>
      allocateNumber(tx, orgA, "invoice", series.id),
    );
    expect(got).toEqual({ seriesId: series.id, number: "B-041" });
    expect((await next(orgA, "invoice")).number).toBe("INV-0003");
  });

  it("refuses another organisation's or another kind's series", async () => {
    const [series] = await db
      .insert(documentSeries)
      .values({ orgId: orgB, kind: "invoice", prefix: "X-" })
      .returning();
    await expect(
      asApp(db, orgA, (tx) => allocateNumber(tx, orgA, "invoice", series.id)),
    ).rejects.toThrow("Number series not found");
    await expect(
      asApp(db, orgB, (tx) =>
        allocateNumber(tx, orgB, "credit_note", series.id),
      ),
    ).rejects.toThrow("Number series not found");
  });

  it("gives the number back when the transaction rolls back", async () => {
    await expect(
      asApp(db, orgA, async (tx) => {
        await allocateNumber(tx, orgA, "quote");
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect((await next(orgA, "quote")).number).toBe("QTE-0002");
  });

  it("has no series for a purchase kind", async () => {
    await expect(next(orgA, "bill")).rejects.toThrow("no number series");
  });
});

describe("R-3: numbers beside existing documents", () => {
  it("skips a number a document already holds and returns that series id", async () => {
    const org = await createOrg(db);
    await createDocument(db, org, "invoice", { number: "INV-0001" });
    const got = await asApp(db, org, (tx) =>
      allocateNumber(tx, org, "invoice"),
    );
    expect(got.number).toBe("INV-0002");
    const [series] = await db
      .select()
      .from(documentSeries)
      .where(eq(documentSeries.orgId, org));
    expect(got.seriesId).toBe(series.id);
    expect(series.nextNumber).toBe(3);
  });

  it("U-6: takes the next free number past own numbers, however many", async () => {
    const org = await createOrg(db);
    await Promise.all(
      Array.from({ length: 21 }, (_, i) =>
        createDocument(db, org, "invoice", { number: pad(i + 1) }),
      ),
    );
    expect(await numberOf(org)).toBe("INV-0022");
  });

  it("takes the only series of a kind as the default, even when it is not marked", async () => {
    const org = await createOrg(db);
    const [only] = await db
      .insert(documentSeries)
      .values({
        orgId: org,
        kind: "invoice",
        prefix: "ONLY-",
        isDefault: false,
      })
      .returning();
    const got = await asApp(db, org, (tx) =>
      allocateNumber(tx, org, "invoice"),
    );
    expect(got).toEqual({ seriesId: only.id, number: "ONLY-0001" });
  });

  it("does not skip the number of a voided sale issued elsewhere", async () => {
    const org = await createOrg(db);
    await createDocument(db, org, "invoice", {
      number: "INV-0001",
      issuer: "external",
      origin: "import",
      status: "void",
    });
    const got = await asApp(db, org, (tx) =>
      allocateNumber(tx, org, "invoice"),
    );
    expect(got.number).toBe("INV-0001");
  });
});

describe("R-3: numbers issued elsewhere (section 18)", () => {
  it.each([
    ["series and aa apart", range(1, 57).map((n) => `INV ${n}`), "INV-0058"],
    [
      "series written twice (our own sends read back)",
      range(1, 6).map((n) => `INV ${pad(n)}`),
      "INV-0007",
    ],
    ["bare numbers", ["1", "2", "3"], "INV-0004"],
    ["no jump when the next one is free", ["INV 57", "INV 58"], "INV-0001"],
    ["another series is not counted", ["XYZ 1", "XYZ 2"], "INV-0001"],
  ])("%s", async (_name, stored, expected) => {
    const org = await createOrg(db);
    await external(org, stored);
    expect(await numberOf(org)).toBe(expected);
    const [series] = await db
      .select()
      .from(documentSeries)
      .where(eq(documentSeries.orgId, org));
    expect(series.nextNumber).toBe(Number(expected.slice(-4)) + 1);
  });

  it("goes past an own typed number after the jump", async () => {
    const org = await createOrg(db);
    await external(org, ["INV 1", "INV 2", "INV 3"]);
    await createDocument(db, org, "invoice", { number: "INV-0004" });
    expect(await numberOf(org)).toBe("INV-0005");
  });

  it("a hand-typed high own number causes no jump", async () => {
    const org = await createOrg(db);
    await createDocument(db, org, "invoice", { number: pad(1) });
    await createDocument(db, org, "invoice", { number: pad(9000) });
    expect(await numberOf(org)).toBe("INV-0002");
    expect(await numberOf(org)).toBe("INV-0003");
  });

  it("a void own number stays taken, a void external one is free", async () => {
    const own = await createOrg(db);
    await createDocument(db, own, "invoice", {
      number: pad(1),
      status: "void",
    });
    expect(await numberOf(own)).toBe("INV-0002");
    const elsewhere = await createOrg(db);
    await external(elsewhere, ["INV 1"], { status: "void" });
    expect(await numberOf(elsewhere)).toBe("INV-0001");
  });

  it("a deleted draft keeps its number", async () => {
    const org = await createOrg(db);
    await createDocument(db, org, "invoice", {
      number: pad(1),
      status: "draft",
      deletedAt: new Date(),
    });
    expect(await numberOf(org)).toBe("INV-0002");
  });

  it("reads only its own organisation and kind", async () => {
    const mine = await createOrg(db);
    const other = await createOrg(db);
    await external(
      other,
      range(1, 5).map((n) => `INV ${n}`),
    );
    await createDocument(db, mine, "credit_note", {
      number: "INV 1",
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    expect(await numberOf(mine)).toBe("INV-0001");
  });

  it("year in the number: the year of the document counts", async () => {
    const org = await createOrg(db);
    const [series] = await db
      .insert(documentSeries)
      .values({
        orgId: org,
        kind: "invoice",
        prefix: "INV-",
        includeYear: true,
        isDefault: true,
      })
      .returning();
    await external(
      org,
      range(1, 57).map((n) => `INV ${`2026-${String(n).padStart(4, "0")}`}`),
    );
    expect(await numberOf(org, series.id, "2027-01-05")).toBe("INV-2027-0001");
    expect(await numberOf(org, series.id, "2026-03-01")).toBe("INV-2026-0058");
  });

  it("another prefix and digit count", async () => {
    const org = await createOrg(db);
    const [series] = await db
      .insert(documentSeries)
      .values({
        orgId: org,
        kind: "invoice",
        prefix: "B-",
        nextNumber: 41,
        digitCount: 3,
      })
      .returning();
    await external(org, ["B 41", "B 42"]);
    expect(await numberOf(org, series.id)).toBe("B-043");
  });
});
