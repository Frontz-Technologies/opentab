import { UnrecoverableError } from "bullmq";
import { z, ZodError } from "zod";
import { INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import {
  READ_STATE,
  classifyExtraction,
  completeSourceRecord,
  getStagedSource,
  isLegitimatelyUnmatched,
  ignoreStagedSource,
  markSourceSettled,
  NOT_INVOICE_REASON,
  resumeSourceRecord,
  saveIncompleteReading,
  setReadState,
  storedReadState,
  type StoredReadState,
  usableFields,
} from "@/lib/documents";
import {
  getAiSettings,
  getAiSettingsSecret,
  isFeatureEnabled,
  type AiSecret,
} from "@/lib/ai";
import {
  ExtractionDeclined,
  extractReceiptData,
  getFile,
} from "@/lib/expenses";
import { createLogger } from "@/lib/logging";
import { isMailboxEnabled } from "@/lib/mailbox";

const log = createLogger("job:process-source-record");

const payloadSchema = z.object({
  orgId: z.string().uuid(),
  inboundDocumentId: z.string().uuid(),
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
  | "done";

/**
 * Why a file may not be sent to the model now, or the key to use. The
 * organisation's own "off" wins over a deployment key: mail comes from
 * strangers, so nothing leaves without the organisation's consent.
 */
async function gate(
  orgId: string,
): Promise<{ state: "stopped" | "no_ai" } | { secret: AiSecret }> {
  if (!(await isMailboxEnabled(orgId))) return { state: "stopped" };
  if (!isFeatureEnabled("extraction")) return { state: "no_ai" };
  const settings = await getAiSettings(orgId);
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
 * Reads one stored mail file with the model and settles the row: a draft
 * expense, a link or a flag (through `completeSourceRecord`), or a to-do for
 * the user. Safe to run again: it stops at any row that is no longer waiting.
 * Nothing is sent to a model when the mailbox is off, AI is off, or no key is
 * set; the file stays and a later run reads it. A failed reading throws so
 * the queue retries; on the last attempt the row is marked `failed`, with no
 * further model call. Only codes are logged: never file names or content.
 */
export async function processSourceRecord(
  rawPayload: unknown,
  opts: { finalAttempt: boolean },
): Promise<{ status: SourceReadStatus }> {
  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) throw new UnrecoverableError("invalid_payload");
  const { orgId, inboundDocumentId: id } = parsed.data;

  const row = await getStagedSource(orgId, id);
  if (!row || row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED)
    return { status: "skipped" };
  const state = storedReadState(row.rawPayloadJson) ?? READ_STATE.PENDING;
  if (row.amount !== null) {
    // A crash after the reading was saved: finish linking or drafting.
    if (state === READ_STATE.DONE) {
      const outcome = await resumeSourceRecord(orgId, id);
      if (outcome && outcome.kind !== "unmatched") {
        await markSourceSettled(orgId, id);
      }
      await tryAgainIfUnsettled(orgId, id, outcome);
    }
    return { status: "skipped" };
  }
  if (!WAITING.includes(state) || !row.filePath) return { status: "skipped" };

  const allowed = await gate(orgId);
  if ("state" in allowed) {
    await setReadState(orgId, id, allowed.state, { from: WAITING });
    return { status: allowed.state };
  }

  try {
    return await readAndSettle(orgId, id, row);
  } catch (err) {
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
      await setReadState(orgId, id, READ_STATE.FAILED, { from: WAITING });
    }
    throw err;
  }
}

async function readAndSettle(
  orgId: string,
  id: string,
  row: NonNullable<Awaited<ReturnType<typeof getStagedSource>>>,
): Promise<{ status: SourceReadStatus }> {
  if (!row.mimeType || !READABLE_TYPES.has(row.mimeType)) {
    await setReadState(orgId, id, READ_STATE.INCOMPLETE, { from: WAITING });
    return { status: "incomplete" };
  }
  const buffer = await getFile(row.filePath!);
  // Storage can be slow: Pause, Disconnect or AI off may have happened since
  // the first check. Look again right before the file leaves.
  const now = await gate(orgId);
  if ("state" in now) {
    await setReadState(orgId, id, now.state, { from: WAITING });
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
        const again = await gate(orgId);
        if ("state" in again) held.state = again.state;
        return held.state === null;
      },
    );
  } catch (err) {
    if (!(err instanceof ExtractionDeclined) || held.state === null) throw err;
    await setReadState(orgId, id, held.state, { from: WAITING });
    return { status: held.state };
  }
  // `null` is a provider or parsing failure, not a verdict: retry.
  if (!data) throw new Error("read_failed");

  const verdict = classifyExtraction(data, new Date());
  if (verdict.kind === "not_invoice") {
    await ignoreStagedSource(orgId, id, NOT_INVOICE_REASON);
    return { status: "not_invoice" };
  }
  if (verdict.kind === "incomplete") {
    // Keep what was usable, so "Create expense" starts from it.
    await saveIncompleteReading(
      orgId,
      id,
      usableFields(data, new Date()),
      WAITING,
    );
    return { status: "incomplete" };
  }
  let outcome;
  try {
    outcome = await completeSourceRecord(orgId, id, verdict.record);
  } catch (err) {
    // A reading the schema rejects never gets better: it becomes a to-do.
    if (err instanceof ZodError) {
      await setReadState(orgId, id, READ_STATE.INCOMPLETE, { from: WAITING });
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
 * A file that was read and saved but ended with no link, expense or flag must
 * be settled again unless it is meant to stay open (a credit note, a currency
 * with no rate). Settling can fail without an error, for example when the rate
 * service is down for a moment: the retry is then queued, not left to the
 * slow sweep. The saved reading is used again; the model is not called.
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
