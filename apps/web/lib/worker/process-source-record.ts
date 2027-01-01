import { findAiLimitError } from "@/lib/ai-usage";
import { UnrecoverableError } from "bullmq";
import { z, ZodError } from "zod";
import { INBOX_ITEM_STATUS } from "@opentab/db/schema";
import {
  READ_STATE,
  classifyExtraction,
  completeSourceRecord,
  fileCurrencyOf,
  paidProofOf,
  saysStillOwed,
  getStagedSource,
  isLegitimatelyUnmatched,
  OrgLockTimeoutError,
  ignoreStagedSource,
  markSourceSettled,
  NOT_INVOICE_REASON,
  resumeSourceRecord,
  saveIncompleteReading,
  setReadState,
  storedReadState,
  type StoredReadState,
  usableFields,
  companyToday,
} from "@/lib/inbox";
import {
  getAiSettings,
  getAiSettingsSecret,
  isFeatureEnabled,
  type AiSecret,
} from "@/lib/ai";
import { ExtractionDeclined, extractReceiptData } from "@/lib/expenses";
import type { FileScope } from "@/lib/files";
import { getFile } from "@/lib/storage";
import { createLogger } from "@/lib/logging";
import { isMailboxEnabled } from "@/lib/mailbox";

const log = createLogger("job:process-source-record");

const payloadSchema = z.object({
  orgId: z.string().uuid(),
  inboxItemId: z.string().uuid(),
});

const READABLE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);
/** States a row may be in while it is still waiting to be read. */
const WAITING: readonly StoredReadState[] = [
  READ_STATE.PENDING,
  READ_STATE.NO_AI,
  READ_STATE.STOPPED,
];

export type SourceReadStatus =
  | "skipped"
  | "stopped"
  | "no_ai"
  | "not_invoice"
  | "incomplete"
  | "done"
  | "busy";

/** Tries for a save that waits for the organisation's turn. */
const SAVE_TRIES = 3;

/**
 * Returns why a file may not go to the model now, or the key. The
 * organisation's own "off" wins over a deployment key: mail comes from
 * strangers, so nothing leaves without consent.
 */
async function gate(
  inOrg: FileScope,
  orgId: string,
): Promise<{ state: "stopped" | "no_ai" } | { secret: AiSecret }> {
  const { enabled, settings } = await inOrg(async (db) => {
    const enabled = await isMailboxEnabled(orgId, db);
    return { enabled, settings: enabled && (await getAiSettings(orgId, db)) };
  });
  if (!enabled) return { state: "stopped" };
  if (!isFeatureEnabled("extraction")) return { state: "no_ai" };
  if (settings && (!settings.enabled || !settings.receiptExtractionEnabled)) {
    return { state: "no_ai" };
  }
  // A stored key that cannot be decrypted counts as AI off, not as a failure.
  const secret = await getAiSettingsSecret(orgId, "extraction").catch(
    () => null,
  );
  return secret ? { secret } : { state: "no_ai" };
}

/**
 * Reads one stored mail file with the model and settles the row. Safe to rerun:
 * stops at any row no longer waiting. Failed reading throws so the queue
 * retries; the last attempt marks failed. Logs codes only, never file names or
 * content. Mailbox or AI off, no key, or a busy turn: no failure is recorded and
 * the file stays for a later run.
 */
export async function processSourceRecord(
  rawPayload: unknown,
  opts: { inOrg: FileScope; finalAttempt: boolean },
): Promise<{ status: SourceReadStatus }> {
  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) throw new UnrecoverableError("invalid_payload");
  const { orgId, inboxItemId: id } = parsed.data;
  const { inOrg } = opts;

  const row = await inOrg((db) => getStagedSource(db, orgId, id));
  if (!row || row.status !== INBOX_ITEM_STATUS.UNMATCHED)
    return { status: "skipped" };
  const state = storedReadState(row.rawPayloadJson) ?? READ_STATE.PENDING;
  if (row.amount !== null) {
    // A crash after the reading was saved: finish linking or drafting.
    if (state === READ_STATE.DONE) {
      const outcome = await resumeSourceRecord(orgId, id);
      if (outcome && outcome.kind !== "unmatched") {
        await inOrg((db) => markSourceSettled(db, orgId, id));
      }
      await tryAgainIfUnsettled(orgId, id, outcome);
    }
    return { status: "skipped" };
  }
  if (!WAITING.includes(state) || !row.storageKey) return { status: "skipped" };

  const allowed = await gate(inOrg, orgId);
  if ("state" in allowed) {
    await mark(inOrg, orgId, id, allowed.state);
    return { status: allowed.state };
  }

  try {
    return await readAndSettle(inOrg, orgId, id, row);
  } catch (err) {
    // Not a failed read: the row still waits, and the sweep queues it again.
    if (err instanceof OrgLockTimeoutError) return { status: "busy" };
    log.warn("reading a file failed", {
      // Only our own codes: other messages can hold what the model read.
      code:
        err instanceof Error &&
        ["read_failed", "settle_failed"].includes(err.message)
          ? err.message
          : "unknown",
      finalAttempt: opts.finalAttempt,
    });
    if (opts.finalAttempt) {
      await mark(inOrg, orgId, id, READ_STATE.FAILED);
    }
    throw err;
  }
}

/** Sets read progress, on a row that is still waiting only. */
function mark(
  inOrg: FileScope,
  orgId: string,
  id: string,
  state: StoredReadState,
) {
  return inOrg((db) => setReadState(db, orgId, id, state, { from: WAITING }));
}

/** Retries the save alone, so a busy turn never sends the file to the model again. */
async function saveInTurn<T>(save: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await save();
    } catch (err) {
      if (!(err instanceof OrgLockTimeoutError) || tries >= SAVE_TRIES) {
        throw err;
      }
    }
  }
}

async function readAndSettle(
  inOrg: FileScope,
  orgId: string,
  id: string,
  row: NonNullable<Awaited<ReturnType<typeof getStagedSource>>>,
): Promise<{ status: SourceReadStatus }> {
  if (!row.mimeType || !READABLE_TYPES.has(row.mimeType)) {
    await mark(inOrg, orgId, id, READ_STATE.INCOMPLETE);
    return { status: "incomplete" };
  }
  const buffer = await getFile(row.storageKey!);
  // Storage can be slow: Pause, Disconnect or AI off may have happened since
  // the first check. Look again right before the file leaves.
  const now = await gate(inOrg, orgId);
  if ("state" in now) {
    await mark(inOrg, orgId, id, now.state);
    return { status: now.state };
  }
  // The capability lookup and the structured call can take a while: check
  // once more right before each call that carries the file.
  const held: { state: "stopped" | "no_ai" | null } = { state: null };
  let data;
  try {
    data = await extractReceiptData(
      buffer,
      row.mimeType,
      now.secret.apiKey,
      now.secret.model,
      [],
      now.secret.baseUrl,
      async () => {
        const again = await gate(inOrg, orgId);
        if ("state" in again) held.state = again.state;
        return held.state === null;
      },
      { orgId, feature: "extraction", keySource: now.secret.keySource },
    );
  } catch (err) {
    // Out of budget or no price: retrying cannot help, so fail at once.
    const limit = findAiLimitError(err);
    if (limit) throw new UnrecoverableError(limit.code);
    if (!(err instanceof ExtractionDeclined) || held.state === null) throw err;
    await mark(inOrg, orgId, id, held.state);
    return { status: held.state };
  }
  // `null` is a provider or parsing failure, not a verdict: retry.
  if (!data) throw new Error("read_failed");

  const today = await inOrg((db) => companyToday(db, orgId));
  const verdict = classifyExtraction(data, new Date());
  if (verdict.kind === "not_invoice") {
    await inOrg((db) => ignoreStagedSource(db, orgId, id, NOT_INVOICE_REASON));
    return { status: "not_invoice" };
  }
  if (verdict.kind === "incomplete") {
    // Keep what was usable, so "Create expense" starts from it.
    const fields = usableFields(data, today);
    await saveInTurn(() =>
      inOrg((db) => saveIncompleteReading(db, orgId, id, fields, WAITING)),
    );
    return { status: "incomplete" };
  }
  let outcome;
  try {
    const currency = await fileCurrencyOf(orgId);
    const proof = paidProofOf(data, verdict, today, currency);
    outcome = await saveInTurn(() =>
      completeSourceRecord(
        orgId,
        id,
        verdict.record,
        proof,
        !proof && saysStillOwed(data),
      ),
    );
  } catch (err) {
    if (err instanceof OrgLockTimeoutError) throw err;
    // A reading the schema rejects never gets better: it becomes a to-do.
    if (err instanceof ZodError) {
      await mark(inOrg, orgId, id, READ_STATE.INCOMPLETE);
      return { status: "incomplete" };
    }
    // The error text may hold what the model read: pass on a code only.
    log.warn("settling a read file failed", {
      code: err instanceof Error ? err.name : "unknown",
    });
    throw new Error("settle_failed");
  }
  await tryAgainIfUnsettled(orgId, id, outcome);
  return { status: "done" };
}

/**
 * A file with no link, expense or flag is settled again unless it is meant to stay open (a credit note, a currency with
 * no rate).
 * Settling can fail silently, so queue a retry instead of the slow sweep.
 * Reuses the saved reading; the model is not called.
 */
async function tryAgainIfUnsettled(
  orgId: string,
  id: string,
  outcome: { kind: string } | null,
): Promise<void> {
  if (outcome?.kind !== "unmatched") return;
  if (await isLegitimatelyUnmatched(orgId, id)) return;
  throw new Error("settle_failed");
}
