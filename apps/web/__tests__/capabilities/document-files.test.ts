import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  documentAttachments,
  files,
  fiscalPeriods,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { createBill, createDocument, voidBill } from "@/lib/books";
import type { ExecutionContext } from "@/lib/capabilities";
import { listDocumentFiles, MAX_DOCUMENT_FILES } from "@/lib/document-files";
import { giveCreditItsFile } from "@/lib/inbox";
import { linkDocumentToBill } from "@/lib/inbox/link";
import type { Role } from "@/lib/permissions";
import { StorageLimitError } from "@/lib/storage";
import { asApp, createOrg } from "../books/writer-fixtures";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";
import { fileOfItem, seedFile } from "../helpers/documents-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

// The files of an expense as the screens change them: the upload actions store
// the bytes, `add_document_file` and `remove_document_file` do the rest.

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  org: "",
  role: undefined as string | undefined,
  keys: [] as string[],
  put: undefined as Error | undefined,
}));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", async (original) => {
  const real = await original<typeof import("@/lib/permissions")>();
  const { USER } = await import("../helpers/capability-fixtures");
  return {
    ...real,
    authorizeSession: async () =>
      h.role === "accountant"
        ? null
        : { org: { id: h.org }, user: { id: USER } },
  };
});
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  putObject: async (key: string) => {
    if (h.put) throw h.put;
    h.keys.push(key);
  },
}));
// The real capabilities, run as a member of the organisation `h.org`.
vi.mock("@/lib/capabilities/core/context", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities/core/context")>()),
  contextForWeb: async (): Promise<ExecutionContext> => {
    const { ctxFor } = await import("../helpers/capability-fixtures");
    const ctx = ctxFor(h.db as never, { role: h.role as Role | undefined });
    return { ...ctx, principal: { ...ctx.principal, orgId: h.org } };
  },
}));

// Before the actions load: they reach the shared db on import.
const test = await setupDb();
setSharedDb(test.db);

const { uploadFile, uploadReceipt } =
  await import("@/app/(app)/expenses/upload-actions");
const { addDocumentFile, removeDocumentFile } =
  await import("@/app/(app)/expenses/bill-actions");

const db = test.db as unknown as TestDatabase;
const org: string = ORG;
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

const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`);
const form = (text: string, bytes: Buffer = pdf(text), forCredit = false) => {
  const data = new FormData();
  data.set("file", new File([new Uint8Array(bytes)], `C:\\scans\\${text}.pdf`));
  if (forCredit) data.set("for", "supplier_credit");
  return data;
};

/** What a refusal names: its reason, and the record it points at. */
function answer(result: Awaited<ReturnType<typeof addDocumentFile>>) {
  if (result.ok) return "ok";
  const issues = Object.fromEntries(
    (result.error.issues ?? []).map((i) => [i.path, i.message]),
  );
  return { code: result.error.code, ...issues };
}

/** The upload of the file button of an expense. */
async function upload(text: string, orgId = org) {
  h.org = orgId;
  return uploadFile(form(text));
}
/** The upload of the form of a new expense. */
async function receipt(text: string, orgId = org, forCredit = false) {
  h.org = orgId;
  return uploadReceipt(form(text, pdf(text), forCredit));
}
async function uploaded(text: string, orgId = org) {
  const stored = await upload(text, orgId);
  if (!stored.ok) throw new Error(stored.error.message);
  return stored.data.fileId;
}
async function attach(documentId: string, fileId: string, orgId = org) {
  h.org = orgId;
  return answer(await addDocumentFile({ documentId, fileId }));
}
/** Upload, then put it on the expense: what the button of its page does. */
async function add(documentId: string, text: string, orgId = org) {
  return attach(documentId, await uploaded(text, orgId), orgId);
}
async function remove(documentId: string, fileId: string, orgId = org) {
  h.org = orgId;
  return answer(await removeDocumentFile({ documentId, fileId }));
}
const list = (documentId: string) =>
  scope(org)((tx) => listDocumentFiles(tx, org, documentId));

const notFound = { code: "not_found" };

beforeAll(async () => {
  h.db = db;
  h.org = org;
  other = await createOrg(db);
});
afterAll(() => test.teardown());

describe("files of an expense", () => {
  it("adds a file under the organisation, with its base name only", async () => {
    const id = await bill();
    expect(await add(id, "one")).toBe("ok");
    const [file] = await list(id);
    expect(file).toMatchObject({ name: "one.pdf", provenance: "manual" });
    expect(file.storageKey.startsWith(`${org}/files/`)).toBe(true);
    expect(h.keys).toContain(file.storageKey);
    expect(await add(id, "one")).toEqual({
      code: "conflict",
      reason: "already_attached",
    });
    expect(await list(id)).toHaveLength(1);
  });

  it("writes an audit row that names the file, for each step", async () => {
    const id = await bill();
    await add(id, "audited");
    const [file] = await list(id);
    await remove(id, file.fileId);
    const rows = await db
      .select({
        capability: auditEvents.capability,
        entity: auditEvents.entity,
        userId: auditEvents.userId,
      })
      .from(auditEvents)
      .where(eq(auditEvents.entityId, file.fileId));
    expect(rows.map((r) => r.capability).sort()).toEqual([
      "add_document_file",
      "claim_file",
      "confirm_file",
      "remove_document_file",
    ]);
    expect(rows.every((r) => r.entity === "file")).toBe(true);
    expect(rows.every((r) => r.userId === USER)).toBe(true);
  });

  it("refuses the file of another expense and names it; a void one frees it", async () => {
    const first = await bill();
    const second = await bill();
    await add(first, "shared");
    expect(await receipt("shared")).toMatchObject({
      ok: false,
      error: {
        issues: [
          { path: "reason", message: "file_in_use" },
          { path: "documentId", message: first },
        ],
      },
    });
    expect(await list(second)).toEqual([]);
    await scope(org)((tx) =>
      voidBill(tx, { orgId: org, documentId: first, withPayment: false }),
    );
    expect(await add(second, "shared")).toBe("ok");
  });

  it("refuses a file another expense took after its upload", async () => {
    const first = await bill();
    const second = await bill();
    const fileId = await uploaded("raced");
    await attach(first, fileId);
    expect(await attach(second, fileId)).toEqual({
      code: "invalid_state",
      reason: "file_in_use",
      documentId: first,
    });
  });

  it("refuses a file whose bytes are gone", async () => {
    const id = await bill();
    const fileId = await uploaded("no-bytes");
    await db.update(files).set({ storedAt: null }).where(eq(files.id, fileId));
    expect(await attach(id, fileId)).toEqual({
      code: "invalid_state",
      reason: "file_gone",
    });
  });

  it("holds ten files at most", async () => {
    const id = await bill();
    for (let i = 0; i < MAX_DOCUMENT_FILES; i++) await add(id, `many-${i}`);
    expect(await add(id, "eleventh")).toEqual({
      code: "conflict",
      reason: "too_many_files",
    });
    expect(await list(id)).toHaveLength(10);
  });

  it("refuses what is no receipt, and another organisation's expense", async () => {
    const id = await bill();
    h.org = org;
    for (const [data, reason] of [
      [form("x", Buffer.from("MZ")), "file_type"],
      [form("x", Buffer.alloc(0)), "file_empty"],
      [form("x", Buffer.alloc(10 * 1024 * 1024 + 1)), "file_too_large"],
      [new FormData(), "file_empty"],
    ] as const) {
      expect(await uploadFile(data)).toMatchObject({
        ok: false,
        error: { issues: [{ path: "reason", message: reason }] },
      });
    }
    expect(await add(id, "theirs", other)).toEqual(notFound);
  });

  it("is refused to a role that may not write", async () => {
    const id = await bill();
    const fileId = await uploaded("role");
    h.role = "accountant";
    try {
      expect(await upload("role-2")).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
      expect(await attach(id, fileId)).toEqual({ code: "forbidden" });
      expect(await remove(id, fileId)).toEqual({ code: "forbidden" });
    } finally {
      h.role = undefined;
    }
  });

  it("says why the bytes were not stored", async () => {
    try {
      for (const [error, reason] of [
        [new StorageLimitError(), "demo_storage"],
        [new Error("disk full"), "upload_failed"],
      ] as const) {
        h.put = error;
        expect(await upload(`refused-${reason}`)).toMatchObject({
          ok: false,
          error: { issues: [{ path: "reason", message: reason }] },
        });
      }
    } finally {
      h.put = undefined;
    }
  });

  it("refuses a file that waits in the inbox", async () => {
    const id = await bill();
    const fileId = await uploaded("waiting");
    await db.insert(inboxItems).values({
      orgId: org,
      source: "mailbox",
      kind: "bill",
      direction: "purchase",
      status: INBOX_ITEM_STATUS.UNMATCHED,
      fileId,
    } as typeof inboxItems.$inferInsert);
    expect(await attach(id, fileId)).toEqual({
      code: "invalid_state",
      reason: "file_in_use",
    });
  });

  it("removes a file; the stored file stays for the cleanup", async () => {
    const id = await bill();
    await add(id, "gone");
    const [file] = await list(id);
    expect(await remove(id, file.fileId)).toBe("ok");
    expect(await list(id)).toEqual([]);
    expect(
      await db.select().from(files).where(eq(files.id, file.fileId)),
    ).toHaveLength(1);
    expect(await remove(id, file.fileId)).toEqual(notFound);
    expect(await remove(id, file.fileId, other)).toEqual(notFound);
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
    expect(await remove(id, file.fileId)).toEqual({
      code: "invalid_state",
      reason: "source_file_locked",
    });
  });

  it("removes nothing in a closed period, and names it", async () => {
    const id = await bill(org, "2025-03-10");
    await add(id, "closed");
    const [file] = await list(id);
    await db.insert(fiscalPeriods).values({
      orgId: org,
      startsOn: "2025-01-01",
      endsOn: "2025-12-31",
      closedAt: new Date(),
    });
    expect(await remove(id, file.fileId)).toEqual({
      code: "invalid_state",
      reason: "period_closed",
      periodStart: "2025-01-01",
      periodEnd: "2025-12-31",
    });
    expect(await list(id)).toHaveLength(1);
  });
});

describe("a receipt uploaded before its expense exists", () => {
  it("marks the file as stored once the bytes are in", async () => {
    const fileId = await uploaded("kept");
    const [row] = await db
      .select({ storedAt: files.storedAt })
      .from(files)
      .where(eq(files.id, fileId));
    expect(row.storedAt).toBeInstanceOf(Date);
  });

  it("stores it once and hands out the id the save takes", async () => {
    expect(await uploaded("new-form")).toBe(await uploaded("new-form"));
  });

  it("refuses the file of another expense at once and names it (B22)", async () => {
    const holder = await bill();
    await add(holder, "held");
    const stored = [...h.keys];
    expect(await receipt("held")).toMatchObject({
      ok: false,
      error: {
        issues: [
          { path: "reason", message: "file_in_use" },
          { path: "documentId", message: holder },
        ],
      },
    });
    // Refused before a byte moves.
    expect(h.keys).toEqual(stored);
    expect((await receipt("held", other)).ok).toBe(true);
  });

  it("goes to an expense the user already has, never across organisations (B21)", async () => {
    const id = await bill();
    const fileId = await uploaded("mine");
    expect(await attach(id, fileId, other)).toEqual(notFound);
    expect(await attach(id, fileId)).toBe("ok");
    expect((await list(id)).map((f) => f.fileId)).toEqual([fileId]);
  });
});

describe("the file of a waiting credit note", () => {
  async function waitingCredit(orgId: string, text: string) {
    const sha = createHash("sha256").update(pdf(text)).digest("hex");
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
  it("is taken by the supplier credit form only, which is told so", async () => {
    const item = await waitingCredit(org, "note-62");

    expect(await receipt("note-62")).toMatchObject({
      ok: false,
      error: {
        issues: [
          { path: "reason", message: "waits_as_credit_note" },
          { path: "inboxId", message: item.id },
        ],
      },
    });
    expect((await receipt("note-62", org, true)).ok).toBe(true);
  });

  it("added to a supplier credit takes its item off the inbox", async () => {
    const mine = await waitingCredit(org, "note-add");
    const theirs = await waitingCredit(other, "note-add");
    const id = await credit();

    expect(await add(id, "note-add")).toBe("ok");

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
      code: "invalid_state",
      reason: "file_in_use",
    });
  });

  it("saved with a new supplier credit is linked in the same step", async () => {
    const mine = await waitingCredit(org, "note-new");
    const theirs = await waitingCredit(other, "note-new");
    const stored = await receipt("note-new", org, true);
    if (!stored.ok) throw new Error(stored.error.message);
    const { fileId } = stored.data;
    const id = await credit();

    await scope(org)((tx) => giveCreditItsFile(tx, org, id, fileId));

    expect((await itemOf(mine.id)).documentId).toBe(id);
    expect((await itemOf(theirs.id)).documentId).toBeNull();
    expect(await list(id)).toHaveLength(1);
  });

  it("books an item whose file the bill form was refused", async () => {
    const item = await waitingCredit(org, "note-refused");
    // Refused: the claim finds the item's own row, which keeps its key.
    expect((await receipt("note-refused")).ok).toBe(false);
    const id = await credit();

    await expect(
      scope(org)((tx) => linkDocumentToBill(tx, org, item, id, "manual")),
    ).resolves.toBe(true);

    const { storageKey } = await fileOfItem(db, item);
    expect(await list(id)).toMatchObject([{ storageKey }]);
  });
});
