import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentSeries } from "@opentab/db/schema";
import { allocateNumber } from "@/lib/books/numbering";
import { DocumentConflictError } from "@/lib/books";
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

  it("U-6: skips 20 taken numbers and refuses past that", async () => {
    const taken = (org: string, count: number) =>
      Promise.all(
        Array.from({ length: count }, (_, i) =>
          createDocument(db, org, "invoice", {
            number: `INV-${String(i + 1).padStart(4, "0")}`,
          }),
        ),
      );
    const ok = await createOrg(db);
    await taken(ok, 20);
    expect(
      (await asApp(db, ok, (tx) => allocateNumber(tx, ok, "invoice"))).number,
    ).toBe("INV-0021");
    const stuck = await createOrg(db);
    await taken(stuck, 21);
    await expect(
      asApp(db, stuck, (tx) => allocateNumber(tx, stuck, "invoice")),
    ).rejects.toBeInstanceOf(DocumentConflictError);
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
