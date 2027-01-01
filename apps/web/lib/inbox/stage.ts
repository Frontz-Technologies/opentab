import { createHash } from "node:crypto";
import { and, count, eq, exists, gte, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  documentAttachments,
  files,
  inboxItems,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { safeExtension } from "@/lib/storage";
import { uploadFile, type FileScope } from "@/lib/files";
import { itemFileJoin } from "./item-file";
import { takeOrgTurn } from "./lock";
import { READ_STATE } from "./read-state";
import { SOURCE_FILE_MAX_BYTES } from "./types";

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
  { kind: "staged"; inboxItemId: string } | { kind: "duplicate" };

/** True when the organisation already holds a file with these exact bytes. */
async function holdsFile(db: Db, orgId: string, sha: string): Promise<boolean> {
  // An upload is stored before its bill is: only a held file counts.
  const [held] = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.orgId, orgId),
        eq(files.sha256, sha),
        or(
          exists(
            db
              .select({ one: sql`1` })
              .from(inboxItems)
              .where(itemFileJoin),
          ),
          exists(
            db
              .select({ one: sql`1` })
              .from(documentAttachments)
              .where(
                and(
                  eq(documentAttachments.orgId, files.orgId),
                  eq(documentAttachments.fileId, files.id),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  return Boolean(held);
}

/**
 * Stages an unread mailbox file as UNMATCHED row with no amount, `pending`.
 * Bytes the org already holds are `duplicate`. The caller has already checked
 * type, size and name. The bytes are stored outside any transaction and before
 * the organisation's turn; a file that then gets no row is left to the sweep.
 */
export async function stageSourceFile(
  inOrg: FileScope,
  orgId: string,
  input: StageInput,
): Promise<StageOutcome> {
  const file = stageSchema.parse(input);
  const sha = createHash("sha256").update(file.buffer).digest("hex");
  if (await inOrg((db) => holdsFile(db, orgId, sha))) {
    return { kind: "duplicate" };
  }
  const { id: fileId } = await uploadFile(inOrg, orgId, {
    bytes: file.buffer,
    name: file.name,
    mime: file.mimeType,
    ext: safeExtension(file.name),
  });
  return inOrg(async (db) => {
    await takeOrgTurn(db, orgId);
    // Again in the turn: the same bytes may have got their row meanwhile.
    if (await holdsFile(db, orgId, sha)) return { kind: "duplicate" };
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId,
        kind: "bill",
        source: INBOX_ITEM_SOURCE.MAILBOX,
        direction: INBOX_ITEM_DIRECTION.PURCHASE,
        externalRef: file.externalRef,
        rawPayloadJson: {
          mail: { date: file.mailDate },
          read: { state: READ_STATE.PENDING },
        },
        fileId,
        fetchedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: inboxItems.id });
    return row
      ? { kind: "staged", inboxItemId: row.id }
      : { kind: "duplicate" };
  });
}

/** How many mailbox files the organisation received since `since`. */
export async function countSourceFilesSince(
  db: Db,
  orgId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        gte(inboxItems.fetchedAt, since),
      ),
    );
  return row?.n ?? 0;
}
