import { z } from "zod";
import { FileGoneError } from "@/lib/books";
import { claimFile, confirmFile } from "@/lib/files";
import {
  attachReceiptFile,
  claimReceipt,
  removeDocumentFile,
  type ReceiptRefusal,
} from "@/lib/document-files";
import { RECEIPT_TYPES } from "@/lib/receipt-limits";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { notFound, refuse, translate } from "./documents/errors";

export const fileEntity = defineEntity({
  name: "file",
  title: "file",
  description: "A stored file, such as the receipt of an expense.",
  singleton: false,
});

const base = {
  entity: "file",
  operation: "act",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["web"],
} as const;

const fileOfDocument = z.strictObject({
  documentId: z.uuid(),
  fileId: z.uuid(),
});

const pages = ({ documentId }: { documentId: string }) => [
  "/expenses",
  `/expenses/${documentId}`,
  "/inbox",
];

/** A refusal of the file rules as the error a screen words. */
function refusal({ reason, documentId, inboxId }: ReceiptRefusal) {
  if (reason === "not_found") return notFound("Expense or file");
  return refuse(
    reason,
    "conflict",
    documentId
      ? { path: "documentId", value: documentId }
      : { path: "inboxId", value: inboxId },
  );
}

const types = RECEIPT_TYPES.map((t) => t.mime);

export const claimFileUpload = defineCapability({
  ...base,
  name: "claim_file",
  action: "claim",
  title: "Claim the row of a file to upload",
  description: "Takes the one row of a file's bytes before they are stored.",
  input: z.strictObject({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive(),
    mime: z.enum(types),
    name: z.string().max(1000),
    /**
     * The receipt of a new expense of this kind, refused when its file belongs
     * to another record. Without it, `add_document_file` judges the file.
     */
    receiptOf: z.enum(["bill", "supplier_credit"]).optional(),
  }),
  output: z.object({ fileId: z.uuid(), storageKey: z.string() }),
  auditId: (_input, output) => (output as { fileId: string }).fileId,
  handler: async (ctx, { receiptOf, ...file }) => {
    const { orgId } = ctx.principal;
    const facts = {
      ...file,
      ext: RECEIPT_TYPES.find((t) => t.mime === file.mime)!.ext,
    };
    if (!receiptOf) {
      const { id, storageKey } = await claimFile(ctx.db, orgId, facts);
      return { fileId: id, storageKey };
    }
    const claimed = await claimReceipt(ctx.db, orgId, facts, {
      forCredit: receiptOf === "supplier_credit",
    });
    if ("reason" in claimed) throw refusal(claimed);
    return claimed;
  },
});

export const confirmFileUpload = defineCapability({
  ...base,
  name: "confirm_file",
  action: "confirm",
  title: "Confirm the bytes of a claimed file",
  description: "Marks a claimed file as stored.",
  input: z.strictObject({ fileId: z.uuid(), storageKey: z.string() }),
  output: z.object({ fileId: z.uuid() }),
  auditId: (input) => (input as { fileId: string }).fileId,
  handler: async (ctx, input) => {
    try {
      await confirmFile(ctx.db, ctx.principal.orgId, input);
    } catch (e) {
      if (e instanceof FileGoneError) throw refuse("file_gone");
      throw e;
    }
    return { fileId: input.fileId };
  },
});

export const addDocumentFile = defineCapability({
  ...base,
  name: "add_document_file",
  action: "add_to_document",
  title: "Add a file to an expense",
  description: "Puts an uploaded file on an expense or a supplier credit.",
  input: fileOfDocument,
  output: z.object({ fileId: z.uuid() }),
  auditId: (input) => (input as { fileId: string }).fileId,
  revalidate: pages,
  handler: async (ctx, { documentId, fileId }) => {
    try {
      const refused = await attachReceiptFile(
        ctx.db,
        ctx.principal.orgId,
        documentId,
        fileId,
      );
      if (refused) throw refusal(refused);
    } catch (e) {
      throw translate(e, "bill");
    }
    return { fileId };
  },
});

export const removeFileOfDocument = defineCapability({
  ...base,
  name: "remove_document_file",
  action: "remove_from_document",
  title: "Remove a file from an expense",
  description:
    "Takes a file off an expense. The daily sweep removes it when nothing else uses it.",
  input: fileOfDocument,
  output: z.object({ fileId: z.uuid() }),
  auditId: (input) => (input as { fileId: string }).fileId,
  revalidate: pages,
  handler: async (ctx, { documentId, fileId }) => {
    try {
      const found = await removeDocumentFile(
        ctx.db,
        ctx.principal.orgId,
        documentId,
        fileId,
      );
      if (!found) throw notFound("Expense or file");
    } catch (e) {
      throw translate(e, "bill");
    }
    return { fileId };
  },
});
