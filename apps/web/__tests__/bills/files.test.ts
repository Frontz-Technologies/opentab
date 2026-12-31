import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  documentAttachments,
  files,
  fiscalPeriods,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { createBill, createDocument, voidBill } from "@/lib/books";
import { asApp, createOrg } from "../books/writer-fixtures";
import { fileOfItem, seedFile } from "../helpers/documents-fixtures";

const stored = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  putObject: async (key: string) => void stored.keys.push(key),
}));

const { giveCreditItsFile } = await import("@/lib/inbox");
const { linkDocumentToBill } = await import("@/lib/inbox/link");
const {
  addDocumentFile,
  attachReceiptFile,
  listDocumentFiles,
  removeDocumentFile,
  storeReceiptFile,
  MAX_DOCUMENT_FILES,
} = await import("@/lib/expenses/document-files");

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

type Tx = Parameters<typeof createBill>[0];
const scope =
  (orgId: string) =>
  <T>(fn: (tx: Tx) => Promise<T>) =>
    asApp(db, orgId, fn);

const bill = (orgId = org, issueDate = "2026-12-14") =>
  scope(orgId)((tx) =>
    createBill(tx, {
      document: {
        orgId,
        kind: "bill",
        origin: "manual",
        counterpartyName: "Acme",
        issueDate,
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
        },
      },
    }),
  ).then((made) => made.id);

const pdf = (text: string) => ({
  bytes: Buffer.from(`%PDF-1.4 ${text}`),
  name: `C:\\scans\\${text}.pdf`,
});
const add = (documentId: string, text: string, orgId = org) =>
  addDocumentFile(scope(orgId), orgId, documentId, pdf(text));
const list = (documentId: string) =>
  scope(org)((tx) => listDocumentFiles(tx, org, documentId));

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
});
afterAll(() => teardown());

describe("files of an expense", () => {
  it("adds a file under the organisation, with its base name only", async () => {
    const id = await bill();
    expect((await add(id, "one")).kind).toBe("added");
    const [file] = await list(id);
    expect(file).toMatchObject({ name: "one.pdf", provenance: "manual" });
    expect(file.storageKey.startsWith(`${org}/files/`)).toBe(true);
    expect(stored.keys).toContain(file.storageKey);
    expect(await add(id, "one")).toEqual({
      kind: "refused",
      code: "alreadyAttached",
    });
    expect(await list(id)).toHaveLength(1);
  });

  it("refuses the file of another expense and names it; a void one frees it", async () => {
    const first = await bill();
    const second = await bill();
    await add(first, "shared");
    expect(await add(second, "shared")).toEqual({
      kind: "refused",
      code: "usedElsewhere",
      documentId: first,
    });
    expect(await list(second)).toEqual([]);
    await scope(org)((tx) =>
      voidBill(tx, { orgId: org, documentId: first, withPayment: false }),
    );
    expect((await add(second, "shared")).kind).toBe("added");
  });

  it("holds ten files at most", async () => {
    const id = await bill();
    for (let i = 0; i < MAX_DOCUMENT_FILES; i++) await add(id, `many-${i}`);
    expect(await add(id, "eleventh")).toEqual({
      kind: "refused",
      code: "tooMany",
    });
    expect(await list(id)).toHaveLength(10);
  });

  it("refuses what is no receipt, and another organisation's expense", async () => {
    const id = await bill();
    const text = { bytes: Buffer.from("MZ"), name: "x.pdf" };
    expect(await addDocumentFile(scope(org), org, id, text)).toEqual({
      kind: "refused",
      code: "type",
    });
    expect(await add(id, "theirs", other)).toEqual({
      kind: "refused",
      code: "notFound",
    });
  });

  it("refuses a file that waits in the inbox", async () => {
    const id = await bill();
    const { bytes } = pdf("waiting");
    const { createHash } = await import("node:crypto");
    await db.insert(inboxItems).values({
      orgId: org,
      source: "upload",
      kind: "bill",
      direction: "purchase",
      status: INBOX_ITEM_STATUS.UNMATCHED,
      fileId: (
        await seedFile(db, org, {
          sha256: createHash("sha256").update(bytes).digest("hex"),
        })
      ).id,
    } as typeof inboxItems.$inferInsert);
    expect(await add(id, "waiting")).toEqual({
      kind: "refused",
      code: "usedElsewhere",
    });
  });

  it("removes a file; the stored file stays for the cleanup", async () => {
    const id = await bill();
    await add(id, "gone");
    const [file] = await list(id);
    expect(
      await scope(org)((tx) => removeDocumentFile(tx, org, id, file.fileId)),
    ).toBe("removed");
    expect(await list(id)).toEqual([]);
    expect(
      await db.select().from(files).where(eq(files.id, file.fileId)),
    ).toHaveLength(1);
    expect(
      await scope(org)((tx) => removeDocumentFile(tx, org, id, file.fileId)),
    ).toBe("notFound");
    expect(
      await scope(other)((tx) =>
        removeDocumentFile(tx, other, id, file.fileId),
      ),
    ).toBe("notFound");
  });

  it("keeps the source file of a booked expense", async () => {
    const id = await bill();
    await add(id, "original");
    const [file] = await list(id);
    await db
      .update(documentAttachments)
      .set({ provenance: "original" })
      .where(
        and(
          eq(documentAttachments.documentId, id),
          eq(documentAttachments.fileId, file.fileId),
        ),
      );
    expect(
      await scope(org)((tx) => removeDocumentFile(tx, org, id, file.fileId)),
    ).toBe("sourceFileLocked");
  });

  it("removes nothing in a closed period", async () => {
    const id = await bill(org, "2025-03-10");
    await add(id, "closed");
    const [file] = await list(id);
    await db.insert(fiscalPeriods).values({
      orgId: org,
      startsOn: "2025-01-01",
      endsOn: "2025-12-31",
      closedAt: new Date(),
    });
    expect(
      await scope(org)((tx) => removeDocumentFile(tx, org, id, file.fileId)),
    ).toBe("periodClosed");
  });
});

const store = (text: string, orgId = org) =>
  storeReceiptFile(scope(orgId), orgId, pdf(text));

describe("a receipt uploaded before its expense exists", () => {
  it("marks the file as stored once the bytes are in", async () => {
    const stored = await storeReceiptFile(scope(org), org, pdf("kept"));
    if (stored.kind !== "stored") throw new Error(stored.kind);
    const [row] = await db
      .select({ storedAt: files.storedAt })
      .from(files)
      .where(eq(files.id, stored.fileId));
    expect(row.storedAt).toBeInstanceOf(Date);
  });

  it("stores it once and hands out the id the save takes", async () => {
    const first = await store("new-form");
    const again = await store("new-form");
    expect(first.kind).toBe("stored");
    expect(again).toMatchObject({
      kind: "stored",
      fileId: (first as { fileId: string }).fileId,
    });
  });

  it("refuses the file of another expense at once and names it (B22)", async () => {
    const holder = await bill();
    await add(holder, "held");
    expect(await store("held")).toEqual({
      kind: "refused",
      code: "usedElsewhere",
      documentId: holder,
    });
    expect((await store("held", other)).kind).toBe("stored");
  });

  it("goes to an expense the user already has, never across organisations (B21)", async () => {
    const id = await bill();
    const up = (await store("mine")) as { fileId: string };
    expect(
      await scope(other)((tx) => attachReceiptFile(tx, other, id, up.fileId)),
    ).toMatchObject({ kind: "refused", code: "notFound" });
    expect(
      await scope(org)((tx) => attachReceiptFile(tx, org, id, up.fileId)),
    ).toEqual({
      kind: "added",
      fileId: up.fileId,
    });
    expect(
      await scope(org)((tx) => attachReceiptFile(tx, org, id, up.fileId)),
    ).toMatchObject({ kind: "refused", code: "alreadyAttached" });
    expect((await list(id)).map((f) => f.fileId)).toEqual([up.fileId]);
  });
});

describe("the file of a waiting credit note", () => {
  async function waitingCredit(orgId: string, text: string) {
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(pdf(text).bytes).digest("hex");
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId,
        source: "mailbox",
        externalRef: `credit-${orgId}-${text}`,
        kind: "supplier_credit",
        direction: "purchase",
        status: INBOX_ITEM_STATUS.UNMATCHED,
        fileId: (
          await seedFile(db, orgId, {
            sha256: sha,
            originalName: `${text}.pdf`,
            size: 62,
            storageKey: `${orgId}/files/${text}.pdf`,
          })
        ).id,
      } as typeof inboxItems.$inferInsert)
      .returning();
    return row;
  }
  const itemOf = async (id: string) =>
    (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
  const credit = () =>
    scope(org)((tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "supplier_credit",
        origin: "manual",
        counterpartyName: "Acme",
        issueDate: "2026-12-14",
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [{ name: "Back", quantity: "1", unitPrice: "62", taxes: [] }],
        },
      }),
    ).then((made) => made.id);
  const upload = (text: string, forCredit: boolean) =>
    storeReceiptFile(scope(org), org, pdf(text), { forCredit });

  it("is taken by the supplier credit form only, which is told so", async () => {
    const item = await waitingCredit(org, "note-62");

    expect(await upload("note-62", false)).toEqual({
      kind: "refused",
      code: "creditNote",
      inboxId: item.id,
    });
    expect((await upload("note-62", true)).kind).toBe("stored");
  });

  it("added to a supplier credit takes its item off the inbox", async () => {
    const mine = await waitingCredit(org, "note-add");
    const theirs = await waitingCredit(other, "note-add");
    const id = await credit();

    expect((await add(id, "note-add")).kind).toBe("added");

    expect(await itemOf(mine.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: id,
    });
    expect((await itemOf(theirs.id)).documentId).toBeNull();
    expect(await list(id)).toHaveLength(1);
  });

  it("is still refused to a bill", async () => {
    await waitingCredit(org, "note-bill");
    expect(await add(await bill(), "note-bill")).toEqual({
      kind: "refused",
      code: "usedElsewhere",
    });
  });

  it("saved with a new supplier credit is linked in the same step", async () => {
    const mine = await waitingCredit(org, "note-new");
    const theirs = await waitingCredit(other, "note-new");
    const stored = await upload("note-new", true);
    if (stored.kind !== "stored") throw new Error("expected stored");
    const id = await credit();

    await scope(org)((tx) => giveCreditItsFile(tx, org, id, stored.fileId));

    expect((await itemOf(mine.id)).documentId).toBe(id);
    expect((await itemOf(theirs.id)).documentId).toBeNull();
    expect(await list(id)).toHaveLength(1);
  });

  it("books an item whose file the bill form was refused", async () => {
    const item = await waitingCredit(org, "note-refused");
    // Refused: the claim finds the item's own row, which keeps its key.
    expect((await upload("note-refused", false)).kind).toBe("refused");
    const id = await credit();

    await expect(
      scope(org)((tx) => linkDocumentToBill(tx, org, item, id, "manual")),
    ).resolves.toBe(true);

    const { storageKey } = await fileOfItem(db, item);
    expect(await list(id)).toMatchObject([{ storageKey }]);
  });
});
