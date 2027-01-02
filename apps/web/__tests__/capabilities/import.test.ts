import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import {
  activities,
  auditEvents,
  contacts,
  documentLines,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

const { holder, file } = vi.hoisted(() => ({
  holder: { current: null as unknown },
  file: { current: null as Buffer | null, keys: [] as string[] },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.current;
  },
}));
// The file is read with the organisation's currency before the command opens.
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFile: async (key: string) => {
    file.keys.push(key);
    if (!file.current) throw Object.assign(new Error("gone"), { gone: true });
    return file.current;
  },
  isMissingFileError: (e: { gone?: boolean }) => e.gone === true,
}));
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { execute } from "@/lib/capabilities";
import { ORG, setupDb, ctxFor } from "../helpers/capability-fixtures";

const IMPORT_ID = "tmp_00000000-0000-4000-8000-000000000001";
const HEADERS = [
  "invoiceNumber",
  "issueDate",
  "contactName",
  "total",
  "itemName",
  "quantity",
  "unitPrice",
  "taxRate",
];

let db: Db;
let teardown: () => Promise<void>;

const invoice = (number: string, over: Record<string, string> = {}) => ({
  invoiceNumber: number,
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  total: "10.00",
  itemName: "Work",
  quantity: "1",
  unitPrice: "10.00",
  taxRate: "0",
  ...over,
});

function upload(rows: Record<string, string>[]) {
  file.current = Buffer.from(
    [
      HEADERS.join(","),
      ...rows.map((r) => HEADERS.map((h) => r[h]).join(",")),
    ].join("\n"),
  );
}

const request = (over: Record<string, unknown> = {}) => ({
  entityKey: "invoices",
  importId: IMPORT_ID,
  mapping: Object.fromEntries(HEADERS.map((h) => [h, h])),
  skippedByUser: [],
  createContacts: true,
  pricesIncludeTax: false,
  numberFormat: "eu",
  ...over,
});

const run = (over: Record<string, unknown> = {}) =>
  execute("import_records", request(over), ctxFor(db));

async function ran(over: Record<string, unknown> = {}) {
  const result = await run(over);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

/** Every batch of the file, as the wizard calls them. */
async function runAll() {
  const batches = [await ran()];
  for (let next = batches[0].nextRow; next !== null;) {
    batches.push(await ran({ afterRow: next }));
    next = batches[batches.length - 1].nextRow;
  }
  return batches;
}

const numbered = (prefix: string) =>
  db
    .select({ id: documents.id, number: documents.number })
    .from(documents)
    .where(and(eq(documents.orgId, ORG), like(documents.number, `${prefix}%`)));

const auditRows = () =>
  db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.capability, "import_records"));

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  holder.current = db;
  await db.insert(contacts).values({ orgId: ORG, displayName: "Acme Co" });
  // A failure that hits every document, for one number only.
  await db.execute(
    sql.raw(`create function t_lost_connection() returns trigger as $$
      begin
        if new.number = 'STOP-200' then
          raise exception 'lost' using errcode = '08006';
        end if;
        return new;
      end $$ language plpgsql`),
  );
  await db.execute(
    sql.raw(`create trigger t_lost_connection before insert on document
      for each row execute function t_lost_connection()`),
  );
});
afterAll(async () => teardown());

describe("import_records", () => {
  it.each(["member", "accountant"] as const)(
    "refuses a %s and writes nothing",
    async (role) => {
      upload([invoice("ROLE-1")]);
      const result = await execute(
        "import_records",
        request(),
        ctxFor(db, { role }),
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
      expect(await numbered("ROLE-")).toHaveLength(0);
    },
  );

  it("takes the price switch as a yes or no, never as text", async () => {
    upload([invoice("TEXT-1")]);
    expect(await run({ pricesIncludeTax: "true" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(await numbered("TEXT-")).toHaveLength(0);
  });

  it("writes nothing when the company is not there", async () => {
    upload([invoice("GONE-1")]);
    const ctx = ctxFor(db);
    const result = await execute("import_records", request(), {
      ...ctx,
      principal: {
        ...ctx.principal,
        orgId: "00000000-0000-0000-0000-000000000000",
      },
    });
    expect(result).toMatchObject({ ok: false });
    expect(await numbered("GONE-")).toHaveLength(0);
  });

  it("writes nothing of a batch whose history row cannot be saved", async () => {
    await db.execute(
      sql.raw(`create function t_no_history() returns trigger as $$
        begin raise exception 'no history'; end $$ language plpgsql`),
    );
    await db.execute(
      sql.raw(`create trigger t_no_history before insert on activities
        for each row execute function t_no_history()`),
    );
    upload([invoice("HIST-1")]);
    try {
      expect(await run()).toMatchObject({
        ok: false,
        error: { code: "internal" },
      });
    } finally {
      await db.execute(sql.raw("drop trigger t_no_history on activities"));
    }
    expect(await numbered("HIST-")).toHaveLength(0);
  });

  it("says that an expired file is expired", async () => {
    file.current = null;
    expect(await run()).toMatchObject({
      ok: false,
      error: {
        code: "not_found",
        issues: [{ path: "reason", message: "import_file_expired" }],
      },
    });
    expect(file.keys.at(-1)).toBe(`${ORG}/imports/tmp/${IMPORT_ID}.csv`);
  });

  it("leaves the others saved when one document is refused", async () => {
    upload([
      invoice("ONE-1"),
      invoice("ONE-2", { total: "11.00" }),
      invoice("ONE-3"),
    ]);
    const before = (await auditRows()).length;
    const batch = await ran();
    expect(batch).toMatchObject({ created: 2, nextRow: null });
    expect(batch.refused).toEqual([
      {
        row: 3,
        cells: expect.objectContaining({ invoiceNumber: "ONE-2" }),
        messages: [
          {
            key: "errorTotalDiffers",
            values: {
              number: "ONE-2",
              fileTotal: "11.00",
              linesTotal: "10.00",
            },
          },
        ],
      },
    ]);
    expect(await numbered("ONE-")).toHaveLength(2);
    const rows = await auditRows();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ outcome: "ok", entityId: IMPORT_ID });
    const [activity] = await db
      .select()
      .from(activities)
      .where(eq(activities.type, "import.run_completed"));
    expect(activity.payload).toEqual({
      entity: "invoices",
      created: 2,
      skippedDup: 0,
      skippedByUser: 0,
      failed: 1,
    });
  });

  it("counts an unticked row in its own call", async () => {
    upload([invoice("UN-1"), invoice("UN-2")]);
    expect(await ran({ skippedByUser: [3] })).toMatchObject({
      created: 1,
      skippedByUser: 1,
    });
  });

  it("writes 450 documents in three batches with three audit rows, and none twice", async () => {
    // The second line of the first document stands at the end of the file.
    const two = { total: "20.00" };
    upload([
      invoice("BIG-0", two),
      ...Array.from({ length: 449 }, (_, i) => invoice(`BIG-${i + 1}`)),
      invoice("BIG-0", { ...two, itemName: "More" }),
    ]);
    const before = (await auditRows()).length;
    const batches = await runAll();
    expect(batches.map((b) => b.created)).toEqual([200, 200, 50]);
    expect(await auditRows()).toHaveLength(before + 3);
    const saved = await numbered("BIG-");
    expect(saved).toHaveLength(450);
    const first = saved.find((d) => d.number === "BIG-0")!;
    expect(
      await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, first.id)),
    ).toHaveLength(2);

    const again = await runAll();
    expect(again.map((b) => b.created)).toEqual([0, 0, 0]);
    expect(again.reduce((n, b) => n + b.skipped.length, 0)).toBe(450);
    expect(await numbered("BIG-")).toHaveLength(450);
  }, 120_000);

  it("keeps a numbered document whole when two columns map to its number", async () => {
    const lines = [
      ...Array.from({ length: 199 }, (_, i) => [`${i + 1}`, `TWO-${i}`]),
      ["1", "TWO-X"],
      ["2", "TWO-X"],
      ["1", "TWO-Y"],
    ];
    const totals: Record<string, string> = { "TWO-X": "20.00" };
    file.current = Buffer.from(
      [
        ["No", ...HEADERS].join(","),
        ...lines.map(([line, number]) => {
          const row = invoice(number, { total: totals[number] ?? "10.00" });
          return [line, ...HEADERS.map((h) => row[h as keyof typeof row])].join(
            ",",
          );
        }),
      ].join("\n"),
    );
    const mapping = Object.fromEntries([
      ["No", "invoiceNumber"],
      ...HEADERS.map((h) => [h, h]),
    ]);
    const first = await ran({ mapping });
    expect(first).toMatchObject({ created: 200, refused: [], nextRow: 201 });
    expect(await ran({ mapping, afterRow: first.nextRow })).toMatchObject({
      created: 1,
      refused: [],
      nextRow: null,
    });
  }, 120_000);

  it("saves both of two equal rows without a number in different batches", async () => {
    const twin = invoice("", { itemName: "Twin" });
    upload([
      twin,
      ...Array.from({ length: 200 }, (_, i) =>
        invoice("", { itemName: `Single ${i}` }),
      ),
      twin,
    ]);
    expect((await runAll()).map((b) => b.created)).toEqual([200, 2]);
    expect((await runAll()).map((b) => b.created)).toEqual([0, 0]);
  }, 120_000);

  it("writes 50 bills a call", async () => {
    const headers = [
      "supplierName",
      "supplierInvoiceNumber",
      "expenseDate",
      "total",
    ];
    file.current = Buffer.from(
      [
        headers.join(","),
        ...Array.from(
          { length: 60 },
          (_, i) => `Supplier,FIFTY-${i},2026-04-25,10.00`,
        ),
      ].join("\n"),
    );
    const request = {
      entityKey: "expenses",
      mapping: Object.fromEntries(headers.map((h) => [h, h])),
    };
    const first = await ran(request);
    expect(first).toMatchObject({ created: 50, nextRow: 51 });
    expect(await ran({ ...request, afterRow: 51 })).toMatchObject({
      created: 10,
      nextRow: null,
    });
  }, 60_000);

  it("keeps the first batch when the second fails, and writes nothing of the second", async () => {
    upload(Array.from({ length: 205 }, (_, i) => invoice(`STOP-${i}`)));
    const first = await ran();
    expect(first.created).toBe(200);
    expect(await run({ afterRow: first.nextRow })).toMatchObject({
      ok: false,
      error: { code: "internal" },
    });
    // STOP-201 to 204 came after the failing one in the same batch.
    expect(await numbered("STOP-")).toHaveLength(200);
  }, 60_000);
});
