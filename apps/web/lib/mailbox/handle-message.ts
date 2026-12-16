import "server-only";
import { createHash } from "node:crypto";
import { stageSourceFile } from "@/lib/documents";
import { enqueueSourceRead } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { ZodError } from "zod";
import { pickAttachmentParts } from "./attachments";
import {
  isDatabaseDataFault,
  mapImapError,
  OwnSideFault,
  rememberRefusedFile,
  StopRun,
} from "./errors";
import { MAX_FILE_BYTES, MIN_IMAGE_BYTES } from "./limits";
import { readCapped } from "./read-part";
import { safeFileName, sniffFile } from "./sniff";
import { mergeCounts, type RunCounts, type SkippedItem } from "./tally";
import type { MailboxMessage } from "./types";

const log = createLogger("mailbox");

export interface HandlerDeps {
  stage: typeof stageSourceFile;
  enqueueRead: (orgId: string, inboundDocumentId: string) => Promise<unknown>;
  now: () => Date;
}

const defaultDeps: HandlerDeps = {
  stage: stageSourceFile,
  enqueueRead: enqueueSourceRead,
  now: () => new Date(),
};

/** imapflow raises this code when a download passes its own size bound. */
function isOverflow(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "DownloadOverflow";
}

/** The connection dropped: no other part of the mail can be read now. */
function isConnectionLost(err: unknown): boolean {
  const code = mapImapError(err);
  return code === "connect_failed" || code === "timeout";
}

/**
 * Ends the run in the middle of a mail when no more files may be stored. The
 * files this mail already stored count first, so the run's limit holds; they
 * come back as known when the mail is read again.
 */
async function ensureRoom(
  mayStage: (storedFromThisMail: number) => Promise<boolean>,
  local: Partial<RunCounts>,
  tally: Partial<RunCounts>,
): Promise<void> {
  // The check reads the database: a failure there is ours, not the mail's.
  const room = await mayStage(local.received ?? 0).catch(() => {
    throw new OwnSideFault();
  });
  if (room) return;
  // The mail is read again, and lists its skipped files then: not twice.
  Object.assign(tally, mergeCounts(tally, { ...local, recentSkipped: [] }));
  throw new StopRun();
}

/**
 * Takes one mail through the checks and into storage. Each attachment goes
 * through size, real file type and duplicate checks, is kept as an unread
 * file, and a read job is queued for it. Nothing is read, opened or trusted
 * from the mail beyond the bytes of the chosen files: the body, subject and
 * sender are never looked at. Safe to run again for the same mail: bytes the
 * organisation already holds come back as `duplicate`.
 *
 * Downloads are one at a time, and each stream is read to its end or
 * destroyed before the next starts. `tally` receives counts and reasons only.
 * It throws when storing fails, so the mail is tried again next run.
 */
export function createMessageHandler(
  orgId: string,
  tally: Partial<RunCounts>,
  deps: HandlerDeps = defaultDeps,
  /**
   * Asked before each file is stored, with the number stored from this mail so
   * far. False ends the run in the middle of the mail with `StopRun`.
   */
  mayStage: (storedFromThisMail: number) => Promise<boolean> = async () => true,
): (message: MailboxMessage) => Promise<void> {
  return async (message) => {
    const day = (message.date ?? deps.now()).toISOString().slice(0, 10);
    const local: Partial<RunCounts> = {
      messages: 1,
      skippedByReason: {},
      recentSkipped: [],
    };
    const skip = (reason: string, name: string) => {
      local.skipped = (local.skipped ?? 0) + 1;
      local.skippedByReason![reason] =
        (local.skippedByReason![reason] ?? 0) + 1;
      const item: SkippedItem = { reason, name, date: day };
      local.recentSkipped!.push(item);
    };
    let done = false;
    try {
      const picked = pickAttachmentParts(message.bodyStructure);
      if (!message.bodyStructure) skip("too_complex", "");
      for (const s of picked.skipped) skip(s.reason, s.name);

      const mailKey = createHash("sha256")
        .update(message.messageId ?? `uid:${message.uid}`)
        .digest("hex")
        .slice(0, 32);

      const handlePart = async (part: (typeof picked.parts)[number]) => {
        const stream = await message.download(part.partId, {
          maxBytes: MAX_FILE_BYTES + 1,
        });
        if (!stream) {
          skip("bad_type", part.name);
          return;
        }
        let read;
        try {
          read = await readCapped(stream, MAX_FILE_BYTES);
        } catch (err) {
          if (!isOverflow(err)) throw err;
          read = { kind: "too_large" as const };
        }
        if (read.kind === "too_large") {
          skip("too_large", part.name);
          return;
        }
        // The declared type and name are never trusted: the bytes decide.
        const type = sniffFile(read.buffer.subarray(0, 16));
        if (!type) {
          skip("bad_type", part.name);
          return;
        }
        if (
          type.mime !== "application/pdf" &&
          read.buffer.length < MIN_IMAGE_BYTES
        ) {
          skip("too_small", part.name);
          return;
        }
        await ensureRoom(mayStage, local, tally);
        const fileName = safeFileName(part.name, type.ext);
        const outcome = await deps
          .stage(orgId, {
            buffer: read.buffer,
            name: fileName,
            mimeType: type.mime as
              | "application/pdf"
              | "image/jpeg"
              | "image/png",
            externalRef: `${mailKey}#${read.sha256}`,
            mailDate: day,
          })
          .catch((err: unknown) => {
            // Input the store or the database refuses is the mail's fault and
            // counts against it. Anything else (storage, connection) is ours
            // and counts for nothing.
            if (err instanceof ZodError || isDatabaseDataFault(err)) {
              // Kept, so a mail given up later can be listed by this name.
              rememberRefusedFile(err, fileName);
              throw err;
            }
            throw new OwnSideFault();
          });
        if (outcome.kind === "duplicate") {
          local.known = (local.known ?? 0) + 1;
          return;
        }
        local.received = (local.received ?? 0) + 1;
        try {
          await deps.enqueueRead(orgId, outcome.inboundDocumentId);
        } catch {
          // The file is kept; the sweep of a later run queues it again.
          log.warn("could not queue a file for reading");
        }
      };
      // One part that fails (storing, say) must not hold back the other parts
      // of its mail: they are stored first, then the mail is tried again.
      let partError: unknown = null;
      for (const part of picked.parts) {
        try {
          await handlePart(part);
        } catch (err) {
          if (err instanceof StopRun || isConnectionLost(err)) throw err;
          // A fault of our own side wins: the mail is read again, uncounted.
          if (partError === null || err instanceof OwnSideFault) {
            partError = err;
          }
        }
      }
      if (partError) throw partError;
      done = true;
    } finally {
      // A mail that throws is read again next run: count it once it is done.
      if (done) Object.assign(tally, mergeCounts(tally, local));
    }
  };
}
