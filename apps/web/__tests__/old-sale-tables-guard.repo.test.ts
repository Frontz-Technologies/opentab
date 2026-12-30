import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  OLD_INVOICE_SEQUENCE_USERS,
  OLD_SALE_TABLE_USERS,
  OLD_SALE_TABLE_WRITERS,
  oldTableSources,
  scanSource,
} from "./helpers/old-sale-table-scan";

const ts = (text: string) => scanSource("lib/example.ts", text);
const sh = (text: string) => scanSource("scripts/example.sh", text);

const repoRoot = path.resolve(process.cwd(), "..", "..");

/** The failure text of a guard that compares the repo with a frozen list. */
const LIST_DRIFT =
  "a new file uses the old sale tables (write to document instead), or a listed one does not any more";

describe("the scan of the old sale tables", () => {
  it("sees a name in an import from the db schema", () => {
    expect(ts(`import { invoices } from "@opentab/db/schema";`)).toEqual({
      uses: true,
      writes: false,
      sequence: false,
    });
  });

  it("sees a name in an import from any module", () => {
    expect(ts(`import { creditNotes } from "@/lib/entities";`)).toEqual({
      uses: true,
      writes: false,
      sequence: false,
    });
  });

  it("sees a name used directly after schema.", () => {
    expect(
      ts(
        `import * as schema from "@opentab/db/schema";\nconst rows = db.select().from(schema.invoiceItems);`,
      ),
    ).toEqual({ uses: true, writes: false, sequence: false });
  });

  it("sees a name on the next line of a multi-line import", () => {
    expect(
      ts(`import {\n  invoiceAttachments,\n} from "@opentab/db/schema";`),
    ).toEqual({ uses: true, writes: false, sequence: false });
  });

  it("sees a tx.query read after any variable", () => {
    expect(ts(`const rows = tx.query.invoices.findMany();`)).toEqual({
      uses: true,
      writes: false,
      sequence: false,
    });
  });

  it("sees a namespace import of the db schema in a read", () => {
    expect(
      ts(
        `import * as s from "@opentab/db/schema";\nconst rows = db.select().from(s.invoices);`,
      ),
    ).toEqual({ uses: true, writes: false, sequence: false });
  });

  it("sees a namespace import of the db in an insert", () => {
    expect(
      ts(`import * as s from "@opentab/db";\nawait db.insert(s.creditNotes);`),
    ).toEqual({ uses: true, writes: true, sequence: false });
  });

  it("cannot see a write through a variable the import renamed", () => {
    expect(
      ts(
        `import { invoices as inv } from "@opentab/db/schema";\nawait db.insert(inv);`,
      ),
    ).toEqual({ uses: true, writes: false, sequence: false });
  });

  it("sees a lower-case raw SQL update", () => {
    expect(ts("const q = sql`update invoice set x = 1`;")).toEqual({
      uses: true,
      writes: true,
      sequence: false,
    });
  });

  it("sees a capitals raw SQL delete from a public table", () => {
    expect(
      ts("const q = sql`DELETE FROM public.credit_note_item WHERE id = 1`;"),
    ).toEqual({ uses: true, writes: true, sequence: false });
  });

  it("does not count a title in a string", () => {
    expect(ts(`const title = "Update invoice numbering";`)).toEqual({
      uses: false,
      writes: false,
      sequence: false,
    });
  });

  it("does not count comments", () => {
    expect(ts(`// from invoice\n/* block: db.insert(invoices) */`)).toEqual({
      uses: false,
      writes: false,
      sequence: false,
    });
  });

  it("sees a write split over lines with a schema. prefix", () => {
    expect(ts("await db\n  .insert(\n    schema.creditNotes\n  );")).toEqual({
      uses: true,
      writes: true,
      sequence: false,
    });
  });

  it("counts invoiceSequences as sequence only", () => {
    expect(
      ts(
        `import { invoiceSequences } from "@opentab/db/schema";\nawait db.insert(invoiceSequences).onConflictDoUpdate({ target: invoiceSequences.key, set: {} });`,
      ),
    ).toEqual({ uses: false, writes: false, sequence: true });
  });

  it("counts raw SQL on the sequence table as sequence only", () => {
    expect(ts("const q = sql`select * from invoice_number_sequence`;")).toEqual(
      { uses: false, writes: false, sequence: true },
    );
  });

  it("does not count other tables whose name starts with invoice", () => {
    expect(
      ts(
        "const a = sql`select * from invoice.created`;\nconst b = sql`select * from invoice-pdf`;",
      ),
    ).toEqual({ uses: false, writes: false, sequence: false });
  });

  it("drops comment lines in a sh file", () => {
    expect(sh("# from invoice\n")).toEqual({
      uses: false,
      writes: false,
      sequence: false,
    });
  });

  it("sees raw SQL in a sh file", () => {
    expect(sh("select count(*) from invoice\n")).toEqual({
      uses: true,
      writes: false,
      sequence: false,
    });
  });
});

describe("the real sources", () => {
  // Scanned once, outside the tests: a scan of the whole tree inside each test
  // can pass the time limit on a slow CI machine.
  const sources = oldTableSources(repoRoot).map(({ path, text }) => ({
    path,
    ...scanSource(path, text),
  }));

  it("reads more than 200 files, with none under __tests__ or the db schema", () => {
    const paths = sources.map((s) => s.path);
    expect(paths.length).toBeGreaterThan(200);
    expect(paths).toContain("scripts/backup-qa/stack.sh");
    expect(paths).toContain("apps/web/worker.ts");
    expect(paths.some((p) => p.startsWith("packages/db/src/"))).toBe(true);
    for (const p of paths) {
      expect(p).not.toContain("/__tests__/");
      expect(p).not.toMatch(/^packages\/db\/src\/schema\//);
    }
  });

  it("matches the frozen users list exactly", () => {
    const users = sources
      .filter((s) => s.uses)
      .map((s) => s.path)
      .sort();
    expect(users, LIST_DRIFT).toEqual([...OLD_SALE_TABLE_USERS].sort());
  });

  it("matches the frozen writers list exactly", () => {
    const writers = sources
      .filter((s) => s.writes)
      .map((s) => s.path)
      .sort();
    expect(writers, LIST_DRIFT).toEqual([...OLD_SALE_TABLE_WRITERS].sort());
  });

  it("matches the frozen sequence list exactly", () => {
    const sequence = sources
      .filter((s) => s.sequence)
      .map((s) => s.path)
      .sort();
    expect(sequence, LIST_DRIFT).toEqual(
      [...OLD_INVOICE_SEQUENCE_USERS].sort(),
    );
  });

  it("keeps every writer a user", () => {
    const users = sources.filter((s) => s.uses).map((s) => s.path);
    for (const writer of OLD_SALE_TABLE_WRITERS) {
      expect(users).toContain(writer);
    }
  });
});
