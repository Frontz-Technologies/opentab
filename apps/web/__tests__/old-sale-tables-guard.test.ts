import { describe, expect, it } from "vitest";
import { scanSource } from "./helpers/old-sale-table-scan";

const ts = (text: string) => scanSource("lib/example.ts", text);
const sh = (text: string) => scanSource("scripts/example.sh", text);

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
