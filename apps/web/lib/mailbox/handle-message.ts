import "server-only";
import { createHash } from "node:crypto";
import type { FileScope } from "@/lib/files";
import {
  OrgLockTimeoutError,
  companyToday,
  stageSourceFile,
  type StageInput,
  type StageOutcome,
} from "@/lib/inbox";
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
  stage: (orgId: string, input: StageInput) => Promise<StageOutcome>;
  enqueueRead: (orgId: string, inboxItemId: string) => Promise<unknown>;
  now: () => Date;
  /** The company's day at a moment. */
  dayOf: (orgId: string, at: Date) => Promise<string>;
}

/** The real store and queue, on the organisation's own scope. */
export const handlerDeps = (inOrg: FileScope): HandlerDeps => ({
  stage: (orgId, input) => stageSourceFile(inOrg, orgId, input),
  enqueueRead: enqueueSourceRead,
  now: () => new Date(),
  dayOf: (orgId, at) => inOrg((db) => companyToday(db, orgId, at)),
});

/** imapflow raises this code when a download passes its own size bound. */
function isOverflow(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "DownloadOverflow";
}

/** The connection dropped: no other part of the mail can be read now. */
function isConnectionLost(err: unknown): boolean {
  const code = mapImapError(err);
  return code === "connect_failed" || code === "timeout";
}

/** Stops the run mid-mail. Files already stored from this mail count first, so the run's limit holds. */
function stopRun(local: Partial<RunCounts>, tally: Partial<RunCounts>): never {
  // The mail is read again, and lists its skipped files then: not twice.
  Object.assign(tally, mergeCounts(tally, { ...local, recentSkipped: [] }));
  throw new StopRun();
}

/** Stops the run when no more files may be stored. */
async function ensureRoom(
  mayStage: (storedFromThisMail: number) => Promise<boolean>,
  local: Partial<RunCounts>,
  tally: Partial<RunCounts>,
): Promise<void> {
  // The check reads the database: a failure there is ours, not the mail's.
  const room = await mayStage(local.received ?? 0).catch(() => {
    throw new OwnSideFault();
  });
  if (!room) stopRun(local, tally);
}

/**
 * Takes one mail through the checks and into storage. Never reads, opens or
 * trusts the body, subject or sender. Safe to re-run: held bytes come back as
 * `duplicate`. Throws when storing fails, so the mail retries next run.
 * Downloads run one at a time; each stream is read to its end or destroyed.
 */
export function createMessageHandler(
  orgId: string,
  tally: Partial<RunCounts>,
  deps: HandlerDeps,
  /**
   * Asked before each file is stored, with the number stored from this mail so
   * far. False ends the run in the middle of the mail with `StopRun`.
   */
  mayStage: (storedFromThisMail: number) => Promise<boolean> = async () => true,
): (message: MailboxMessage) => Promise<void> {
  return async (message) => {
    const day = await deps.dayOf(orgId, message.date ?? deps.now());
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
              "application/pdf" | "image/jpeg" | "image/png",
            externalRef: `${mailKey}#${read.sha256}`,
            mailDate: day,
          })
          .catch((err: unknown) => {
            // Refusals from the store or database are the mail's fault and
            // count against it; storage and connection faults are ours and
            // count for nothing. A busy turn is no fault at all.
            if (err instanceof OrgLockTimeoutError) stopRun(local, tally);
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
          await deps.enqueueRead(orgId, outcome.inboxItemId);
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
