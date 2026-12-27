import { createHash } from "node:crypto";
import { and, count, eq, gte } from "drizzle-orm";
import { z } from "zod";
import {
  expenseAttachments,
  expenses,
  files,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_SOURCE,
  invoiceAttachments,
  invoices,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import { withOrgLock } from "./lock";
import { READ_STATE } from "./read-state";
import { SOURCE_FILE_MAX_BYTES, SOURCE_RECORD_KIND } from "./types";

// Control characters (NUL included) break the database and log lines.
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => !CONTROL.test(v) && v.isWellFormed());

const stageSchema = z.object({
  buffer: z
    .instanceof(Buffer)
    .refine((b) => b.length > 0 && b.length <= SOURCE_FILE_MAX_BYTES),
  name: text(255),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
  /** Unique per file: the caller joins the mail id and the file's sha256. */
  externalRef: text(255),
  /** The mail's own day (`YYYY-MM-DD`), kept for the period of a file no one read. */
  mailDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type StageInput = z.input<typeof stageSchema>;

export type StageOutcome =
  { kind: "staged"; inboundDocumentId: string } | { kind: "duplicate" };

/** True when the organisation already holds a file with these exact bytes. */
async function holdsFile(orgId: string, sha: string): Promise<boolean> {
  const [inbound] = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.contentSha256, sha),
      ),
    )
    .limit(1);
  if (inbound) return true;
  const [onExpense] = await db
    .select({ id: expenseAttachments.id })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(and(eq(expenses.orgId, orgId), eq(expenseAttachments.fileHash, sha)))
    .limit(1);
  if (onExpense) return true;
  const [onInvoice] = await db
    .select({ id: invoiceAttachments.id })
    .from(invoiceAttachments)
    .innerJoin(invoices, eq(invoices.id, invoiceAttachments.invoiceId))
    .where(and(eq(invoices.orgId, orgId), eq(invoiceAttachments.fileHash, sha)))
    .limit(1);
  if (onInvoice) return true;
  const [onDocument] = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.sha256, sha)))
    .limit(1);
  return Boolean(onDocument);
}

/**
 * Stages an unread mailbox file as UNMATCHED row with no amount, `pending`.
 * Bytes the org already holds are `duplicate`; nothing is stored. The caller has already checked type, size and
 * name; no network call is made.
 */
export async function stageSourceFile(
  orgId: string,
  input: StageInput,
): Promise<StageOutcome> {
  const file = stageSchema.parse(input);
  const sha = createHash("sha256").update(file.buffer).digest("hex");
  return withOrgLock(orgId, async () => {
    if (await holdsFile(orgId, sha)) return { kind: "duplicate" };
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    if (!org) throw new Error("Organisation not found");
    const filePath = await storeSourceFile(orgId, sha, file.buffer, file.name);
    const [row] = await db
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: org.countryCode ?? "GR",
        kind: SOURCE_RECORD_KIND.INVOICE,
        source: INBOUND_DOCUMENT_SOURCE.MAILBOX,
        direction: INBOUND_DOCUMENT_DIRECTION.PURCHASE,
        externalRef: file.externalRef,
        rawPayloadJson: {
          mail: { date: file.mailDate },
          read: { state: READ_STATE.PENDING },
        },
        contentSha256: sha,
        filePath,
        fileName: file.name,
        mimeType: file.mimeType,
        fileSize: file.buffer.length,
        fetchedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: inboundDocuments.id });
    return row
      ? { kind: "staged", inboundDocumentId: row.id }
      : { kind: "duplicate" };
  });
}

/** How many mailbox files the organisation received since `since`. */
export async function countSourceFilesSince(
  orgId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        gte(inboundDocuments.fetchedAt, since),
      ),
    );
  return row?.n ?? 0;
}
