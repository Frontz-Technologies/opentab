"use server";

import { revalidatePath } from "next/cache";
import {
  confirmNoVat,
  createExpenseFromSourceRecord,
  ignoreSourceRecord,
  resolveFlag,
  type FlagAction,
  type NotDraftableReason,
  type SourceChange,
} from "@/lib/documents";
import {
  flagIdSchema,
  markNoVatSchema,
  sourceChangeSchema,
  sourceRecordIdSchema,
} from "@/lib/entities";
import { fillMissingVat, prepareReceivedFromRow } from "@/lib/country";
import { getSession } from "@/lib/session";

type ActionResult =
  | { success: true; expenseId?: string; existing?: true }
  | {
      success: false;
      error: "invalid" | "forbidden" | "not_found" | "unsupported" | "changed";
      reason?: NotDraftableReason;
    };

/**
 * Session check and role check shared by every action here. The org always
 * comes from the session. Accountants can read documents but not change them.
 */
async function authorize() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role === "accountant") return null;
  return { orgId: session.org.id, userId: session.user.id };
}

function refresh() {
  revalidatePath("/inbox");
  revalidatePath("/expenses");
}

async function settleFlag(
  input: unknown,
  action: FlagAction,
  expected?: SourceChange,
  signedIn?: NonNullable<Awaited<ReturnType<typeof authorize>>>,
): Promise<ActionResult> {
  const auth = signedIn ?? (await authorize());
  const parsed = flagIdSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!auth) return { success: false, error: "forbidden" };

  const result = await resolveFlag(
    auth.orgId,
    parsed.data.flagId,
    action,
    fillMissingVat,
    { userId: auth.userId, expected },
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
      return { success: false, error: "changed" };
    case "invalid":
      return { success: false, error: "invalid" };
    default:
      return { success: false, error: "not_found" };
  }
}

/**
 * Replaces the expense's lines with the source (myDATA) record's and settles
 * the flag. `shown` is what the confirm dialog showed; the write happens only
 * if those amounts still hold.
 */
export async function applySourceValues(
  flagId: string,
  shown: SourceChange,
): Promise<ActionResult> {
  const auth = await authorize();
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
export async function sameDocument(flagId: string): Promise<ActionResult> {
  const result = await settleFlag({ flagId }, "same_document");
  // An expense was deleted, so the totals move.
  revalidatePath("/reports");
  revalidatePath("/dashboard");
  return result;
}

/** "Different": two documents. Closes the card and keeps both expenses. */
export async function markDifferent(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "different");
}

/**
 * "Mark as done" for a flag with no other way out: closes it without a
 * decision. An unlinked source record behind it is ignored, not turned into
 * an expense.
 */
export async function markFlagDone(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "dismiss");
}

/** Records that a zero-VAT expense is correct. */
export async function markNoVat(expenseId: string): Promise<ActionResult> {
  const auth = await authorize();
  const parsed = markNoVatSchema.safeParse({ expenseId });
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!auth) return { success: false, error: "forbidden" };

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
  const auth = await authorize();
  const parsed = sourceRecordIdSchema.safeParse({ inboundDocumentId: input });
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!auth) return { success: false, error: "forbidden" };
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
    { afterLink: fillMissingVat },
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
