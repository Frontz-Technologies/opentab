import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documentLines,
  documents,
  files,
} from "@opentab/db/schema";
import {
  attachFile,
  createDocument,
  detachFile,
  DocumentNotFoundError,
  InvalidTransitionError,
  PeriodClosedError,
  updateDocumentHeader,
  type HeaderChanges,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createContact,
  createDocument as fixture,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const draft = async (pricesIncludeTax = false) =>
  (
    await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        pricesIncludeTax,
        content: {
          mode: "computed",
          lines: [
            { name: "A", quantity: "1", unitPrice: "100.00", taxes: [vat24] },
          ],
          documentTaxes: [
            { taxType: "stamp_duty", categoryCode: null, amount: "3.00" },
          ],
        },
      }),
    )
  ).id;
const edit = (orgId: string, documentId: string, changes: HeaderChanges) =>
  asApp(db, orgId, (tx) =>
    updateDocumentHeader(tx, { orgId, documentId, changes }),
  );
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("updateDocumentHeader", () => {
  it("changes header fields without touching lines or totals", async () => {
    const id = await draft();
    await edit(org, id, { notes: "Thanks", dueDate: "2026-03-10" });
    expect(await rowOf(id)).toMatchObject({
      notes: "Thanks",
      dueDate: "2026-03-10",
      payableTotal: "127.00",
    });
  });

  it("recomputes lines and totals when prices start to include tax", async () => {
    const id = await draft();
    await edit(org, id, { pricesIncludeTax: true });
    const row = await rowOf(id);
    // 100.00 is now gross: net 80.65, VAT 19.35, plus the 3.00 stamp duty.
    expect(row).toMatchObject({
      pricesIncludeTax: true,
      lineNetTotal: "80.65",
      vatTotal: "19.35",
      payableTotal: "103.00",
    });
  });

  it("refuses an issued invoice and names what is allowed", async () => {
    const id = await fixture(db, org, "invoice");
    await expect(edit(org, id, { notes: "x" })).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
  });

  it("refuses moving into or out of a closed period", async () => {
    const o = await createOrg(db);
    await closePeriod(db, o, "2026-01-01", "2026-03-31");
    const out = await fixture(db, o, "invoice", {
      status: "draft",
      number: null,
      issueDate: "2026-04-01",
    });
    await expect(
      edit(o, out, { issueDate: "2026-03-31" }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    const inside = await fixture(db, o, "invoice", {
      status: "draft",
      number: null,
      issueDate: "2026-02-01",
    });
    await expect(edit(o, inside, { notes: "x" })).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
  });

  it("does not see another organisation's document", async () => {
    const id = await draft();
    await expect(edit(other, id, { notes: "x" })).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    expect(
      await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, id)),
    ).toHaveLength(1);
  });
});

describe("attachFile and detachFile", () => {
  const newFile = async (orgId: string) =>
    (
      await db
        .insert(files)
        .values({
          orgId,
          storageKey: `k-${crypto.randomUUID()}`,
          sha256: "a".repeat(64),
          mimeType: "application/pdf",
          size: 1,
          originalName: "r.pdf",
        })
        .returning()
    )[0].id;
  const attach = (orgId: string, documentId: string, fileId: string) =>
    asApp(db, orgId, (tx) =>
      attachFile(tx, { orgId, documentId, fileId, provenance: "manual" }),
    );
  const count = async (documentId: string) =>
    (
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, documentId))
    ).length;

  it("attaches once, also in a closed period, and detaches", async () => {
    const o = await createOrg(db);
    await closePeriod(db, o, "2026-01-01", "2026-03-31");
    const id = await fixture(db, o, "invoice", { issueDate: "2026-02-01" });
    const file = await newFile(o);
    await attach(o, id, file);
    await attach(o, id, file);
    expect(await count(id)).toBe(1);
    await asApp(db, o, (tx) =>
      detachFile(tx, { orgId: o, documentId: id, fileId: file }),
    );
    expect(await count(id)).toBe(0);
  });

  it("refuses another organisation's document or file", async () => {
    const id = await fixture(db, org, "invoice");
    const foreign = await newFile(other);
    await expect(attach(other, id, foreign)).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await expect(attach(org, id, foreign)).rejects.toMatchObject({
      code: "reference",
    });
  });
});
