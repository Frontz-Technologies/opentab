import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentSeries } from "@opentab/db/schema";
import { applyTransition, type SeriesFormat } from "@/lib/books";
import { nextNumber } from "@/lib/books/numbering";
import { readSeries, saveSeries } from "@/lib/books/series-settings";
import { addLine, asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

const save = (
  orgId: string,
  kind: Parameters<typeof saveSeries>[2],
  fields: Parameters<typeof saveSeries>[3],
) => asApp(db, orgId, (tx) => saveSeries(tx, orgId, kind, fields));
const read = (orgId: string, kind: Parameters<typeof readSeries>[2]) =>
  asApp(db, orgId, (tx) => readSeries(tx, orgId, kind));

/** A draft invoice with a line, so it can be issued. */
async function draftInvoice(orgId: string): Promise<string> {
  const id = await createDocument(db, orgId, "invoice", {
    status: "draft",
    number: null,
  });
  await addLine(db, orgId, id);
  return id;
}
const issue = (orgId: string, documentId: string) =>
  asApp(db, orgId, (tx) =>
    applyTransition(tx, { orgId, documentId, action: "issue" }),
  );
const rowsOf = (orgId: string) =>
  db.select().from(documentSeries).where(eq(documentSeries.orgId, orgId));

describe("saveSeries and readSeries", () => {
  it("a new organisation saves a prefix before any invoice: the first issue uses it", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", { prefix: "A-" });
    const got = await issue(org, await draftInvoice(org));
    expect(got.number).toBe("A-0001");
  });

  it("a saved prefix and digit count apply to the next issue; the credit note series is unchanged", async () => {
    const org = await createOrg(db);
    for (let i = 0; i < 3; i++) {
      expect((await issue(org, await draftInvoice(org))).number).toBe(
        `INV-000${i + 1}`,
      );
    }
    const creditId = await createDocument(db, org, "credit_note", {
      status: "draft",
      number: null,
    });
    await addLine(db, org, creditId);
    expect((await issue(org, creditId)).number).toBe("CN-0001");

    await save(org, "invoice", { prefix: "A-", digitCount: 5 });

    expect((await issue(org, await draftInvoice(org))).number).toBe("A-00004");
    const credit = await read(org, "credit_note");
    expect(credit).toMatchObject({ prefix: "CN-", nextNumber: 2 });
  });

  it("an issued invoice and an issued credit note use the saved number pattern", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", {
      prefix: "A-",
      pattern: "{prefix}{year}/{month}-{counter:5}",
    });
    await save(org, "credit_note", {
      prefix: "C-",
      pattern: "{year}.{prefix}{counter:3}",
    });
    expect((await issue(org, await draftInvoice(org))).number).toBe(
      "A-2026/02-00001",
    );
    expect((await issue(org, await draftInvoice(org))).number).toBe(
      "A-2026/02-00002",
    );
    const creditId = await createDocument(db, org, "credit_note", {
      status: "draft",
      number: null,
    });
    await addLine(db, org, creditId);
    expect((await issue(org, creditId)).number).toBe("2026.C-001");
  });

  it("sends only what is given: the rest keeps its stored value", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", { prefix: "X-" });
    const stored = await save(org, "invoice", { digitCount: 6 });
    expect(stored).toMatchObject({ prefix: "X-", digitCount: 6 });
    expect(stored.nextNumber).toBe(1);
  });

  it("sends no field on a new organisation: the default prefix comes back", async () => {
    const org = await createOrg(db);
    const stored = await save(org, "invoice", {});
    expect(stored).toMatchObject({
      prefix: "INV-",
      digitCount: 4,
      isDefault: true,
    });
  });

  it("leaves another organisation's series alone; a missing one reads null", async () => {
    const mine = await createOrg(db);
    const other = await createOrg(db);
    const empty = await createOrg(db);
    await save(other, "invoice", { prefix: "B-" });
    await save(mine, "invoice", { prefix: "A-" });

    const theirs = await read(other, "invoice");
    expect(theirs).toMatchObject({ prefix: "B-" });
    expect(await read(empty, "invoice")).toBeNull();
  });

  it("a second first save updates the row of the first", async () => {
    const org = await createOrg(db);
    await Promise.all([
      save(org, "invoice", { prefix: "A-" }),
      save(org, "invoice", { prefix: "A-" }),
    ]);
    const rows = await rowsOf(org);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ prefix: "A-", isDefault: true });
  });
});

/** Numbers as an import or the tax authority stores them: issuer external. */
const imported = (org: string, numbers: string[], over = {}) =>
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

describe("nextNumber", () => {
  const peek = (orgId: string, date?: string, format?: SeriesFormat) =>
    asApp(db, orgId, (tx) => nextNumber(tx, orgId, "invoice", date, format));

  it("is 1 when nothing is issued", async () => {
    const org = await createOrg(db);
    expect(await peek(org)).toBe(1);
  });

  it("passes over numbers imported from the tax authority", async () => {
    const org = await createOrg(db);
    await imported(org, ["INV-0001", "INV-0002", "INV-0003"]);
    expect(await peek(org)).toBe(4);
  });

  it("frees a void external number, as allocateNumber sees it", async () => {
    const org = await createOrg(db);
    await imported(org, ["INV-0001", "INV-0002"]);
    await imported(org, ["INV-0003"], { status: "void" });
    expect(await peek(org)).toBe(3);
  });

  it("does not count another organisation's numbers", async () => {
    const mine = await createOrg(db);
    const other = await createOrg(db);
    await imported(other, ["INV-0001", "INV-0002", "INV-0003", "INV-0004"]);
    expect(await peek(mine)).toBe(1);
  });

  it("changes nothing when called twice", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", {});
    await imported(org, ["INV-0001", "INV-0002", "INV-0003"]);
    expect(await peek(org)).toBe(4);
    expect(await peek(org)).toBe(4);
    const [series] = await rowsOf(org);
    expect(series.nextNumber).toBe(1);
  });

  it("equals the number the next issue gets", async () => {
    const org = await createOrg(db);
    await imported(org, ["INV-0001", "INV-0002", "INV-0003"]);
    const shown = await peek(org, "2026-02-10");
    const got = await issue(org, await draftInvoice(org));
    expect(got.number).toBe(`INV-${String(shown).padStart(4, "0")}`);
  });
});

/** 57 numbers imported, INV-0001 to INV-0057, the series counter still 1. */
const INV57 = Array.from(
  { length: 57 },
  (_, i) => `INV-${String(i + 1).padStart(4, "0")}`,
);

describe("nextNumber for a typed format", () => {
  const peek = (orgId: string, format: SeriesFormat) =>
    asApp(db, orgId, (tx) =>
      nextNumber(tx, orgId, "invoice", undefined, format),
    );
  const trailing = (number: string) => Number(/(\d+)$/.exec(number)?.[1]);

  it("counts the imported numbers under a typed prefix, as the next issue does", async () => {
    const cases: { numbers: string[]; format: SeriesFormat }[] = [
      {
        numbers: INV57,
        format: {
          prefix: "INV",
          digitCount: 4,
          includeYear: false,
          pattern: null,
        },
      },
      {
        numbers: INV57,
        format: {
          prefix: "A-",
          digitCount: 4,
          includeYear: false,
          pattern: null,
        },
      },
      {
        numbers: Array.from({ length: 57 }, (_, i) => String(i + 1)),
        format: {
          prefix: "A-",
          digitCount: 4,
          includeYear: false,
          pattern: null,
        },
      },
    ];
    for (const { numbers, format } of cases) {
      const org = await createOrg(db);
      await imported(org, numbers);
      const shown = await peek(org, format);
      await save(org, "invoice", format);
      const got = await issue(org, await draftInvoice(org));
      expect(trailing(got.number ?? "")).toBe(shown);
    }
  });

  it("does not count another organisation's numbers under a typed prefix", async () => {
    const mine = await createOrg(db);
    const other = await createOrg(db);
    await imported(other, INV57);
    expect(
      await peek(mine, {
        prefix: "INV",
        digitCount: 4,
        includeYear: false,
        pattern: null,
      }),
    ).toBe(1);
  });
});
