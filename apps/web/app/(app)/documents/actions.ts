"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  confirmNoVat,
  createExpenseFromSourceRecord,
  ignoreSourceRecord,
  resolveFlag,
  type FlagAction,
  type NotDraftableReason,
  type SourceChange,
} from "@/lib/documents";
import type { ConfirmedPayments } from "@/lib/books";
import {
  confirmedPaymentsSchema,
  flagIdSchema,
  markNoVatSchema,
  sourceChangeSchema,
  sourceRecordIdSchema,
} from "@/lib/entities";
import { fillMissingVat, prepareReceivedFromRow } from "@/lib/country";
import { authorize, type Principal } from "@/lib/permissions";

type ActionResult =
  | { success: true; expenseId?: string; existing?: true }
  | {
      success: false;
      error:
        | "invalid"
        | "forbidden"
        | "not_found"
        | "unsupported"
        | "changed"
        | "payments_changed";
      reason?: NotDraftableReason;
    };

function refresh() {
  revalidatePath("/inbox");
  revalidatePath("/expenses");
}

async function settleFlag(
  input: unknown,
  action: FlagAction,
  expected?: SourceChange,
  signedIn?: Principal,
  confirmed?: ConfirmedPayments,
): Promise<ActionResult> {
  const auth = signedIn ?? (await authorize("books.write"));
  if (!auth) return { success: false, error: "forbidden" };
  const parsed = flagIdSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "invalid" };

  const result = await resolveFlag(
    auth.orgId,
    parsed.data.flagId,
    action,
    fillMissingVat,
    { userId: auth.userId, expected, confirmed },
    prepareReceivedFromRow,
  );
  refresh();
  switch (result.kind) {
    case "created":
      return { success: true, expenseId: result.expenseId };
    case "linked":
      return { success: true, expenseId: result.expenseId, existing: true };
    case "resolved":
    case "dismissed":
      return { success: true };
    case "unsupported":
      return { success: false, error: "unsupported", reason: result.reason };
    case "changed":
    case "payments_changed":
      return { success: false, error: result.kind };
    case "invalid":
      return { success: false, error: "invalid" };
    default:
      return { success: false, error: "not_found" };
  }
}

/**
 * Replaces the expense lines with the source record's and settles the flag.
 * Writes only if the amounts shown in the confirm dialog still hold.
 */
export async function applySourceValues(
  flagId: string,
  shown: SourceChange,
): Promise<ActionResult> {
  const auth = await authorize("books.write");
  if (!auth) return { success: false, error: "forbidden" };
  const expected = sourceChangeSchema.safeParse(shown);
  if (!expected.success) return { success: false, error: "invalid" };
  return settleFlag({ flagId }, "use_source", expected.data, auth);
}

/** Keeps the user's own record and settles the flag. */
export async function keepMine(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "keep");
}

/** "It is a duplicate": settles the flag and links the received record to the expense. */
export async function confirmDuplicate(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "duplicate");
}

/** "Not a duplicate": the received record becomes its own expense. */
export async function notDuplicate(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "not_duplicate");
}

/** "Same document": the record joins the older expense and the new draft is removed. */
export async function sameDocument(
  flagId: string,
  confirmed?: ConfirmedPayments,
): Promise<ActionResult> {
  const shown = confirmedPaymentsSchema.safeParse(confirmed);
  if (!shown.success) return { success: false, error: "invalid" };
  const result = await settleFlag(
    { flagId },
    "same_document",
    undefined,
    undefined,
    shown.data,
  );
  // An expense was deleted, so the totals move.
  revalidatePath("/reports");
  revalidatePath("/dashboard");
  return result;
}

/** "Different": two documents. Closes the card and keeps both expenses. */
export async function markDifferent(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "different");
}

/** Closes a flag with no decision; ignores an unlinked source record. */
export async function markFlagDone(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "dismiss");
}

/** Records that a zero-VAT expense is correct. */
export async function markNoVat(expenseId: string): Promise<ActionResult> {
  const auth = await authorize("books.write");
  if (!auth) return { success: false, error: "forbidden" };
  const parsed = markNoVatSchema.safeParse({ expenseId });
  if (!parsed.success) return { success: false, error: "invalid" };

  const result = await confirmNoVat(auth.orgId, parsed.data.expenseId);
  refresh();
  return result.kind === "confirmed"
    ? { success: true }
    : { success: false, error: result.kind };
}

async function parseRecordId(
  input: string,
): Promise<
  | { orgId: string; inboundDocumentId: string }
  | Extract<ActionResult, { success: false }>
> {
  const auth = await authorize("books.write");
  if (!auth) return { success: false, error: "forbidden" };
  const parsed = sourceRecordIdSchema.safeParse({ inboundDocumentId: input });
  if (!parsed.success) return { success: false, error: "invalid" };
  return {
    orgId: auth.orgId,
    inboundDocumentId: parsed.data.inboundDocumentId,
  };
}

/** Drafts an expense from a received invoice or receipt record. */
export async function createExpenseFromRecord(
  inboundDocumentId: string,
): Promise<ActionResult> {
  const input = await parseRecordId(inboundDocumentId);
  if ("success" in input) return input;

  const result = await createExpenseFromSourceRecord(
    input.orgId,
    input.inboundDocumentId,
    { afterLink: fillMissingVat, prepare: prepareReceivedFromRow },
  );
  refresh();
  if (result.kind === "created") {
    return { success: true, expenseId: result.expenseId };
  }
  if (result.kind === "exists") {
    return { success: true, expenseId: result.expenseId, existing: true };
  }
  return result.kind === "unsupported"
    ? { success: false, error: "unsupported", reason: result.reason }
    : { success: false, error: "not_found" };
}

/** Ignores a source record so it leaves the to-do list. */
export async function ignoreRecord(
  inboundDocumentId: string,
): Promise<ActionResult> {
  const input = await parseRecordId(inboundDocumentId);
  if ("success" in input) return input;

  const result = await ignoreSourceRecord(input.orgId, input.inboundDocumentId);
  refresh();
  return result === "ignored"
    ? { success: true }
    : { success: false, error: "not_found" };
}
