"use server";

import { revalidatePath } from "next/cache";
import {
  confirmNoVat,
  createExpenseFromSourceRecord,
  ignoreSourceRecord,
  resolveFlag,
  type FlagAction,
  type NotDraftableReason,
} from "@/lib/documents";
import {
  flagIdSchema,
  markNoVatSchema,
  sourceRecordIdSchema,
} from "@/lib/entities";
import { buildReceivedFromRow, fillMissingVat } from "@/lib/country";
import { getSession } from "@/lib/session";

type ActionResult =
  | { success: true; expenseId?: string; existing?: true }
  | {
      success: false;
      error: "invalid" | "forbidden" | "not_found" | "unsupported";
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
  return session.org.id;
}

function refresh() {
  revalidatePath("/inbox");
  revalidatePath("/expenses");
}

async function settleFlag(
  input: unknown,
  action: FlagAction,
): Promise<ActionResult> {
  const orgId = await authorize();
  const parsed = flagIdSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!orgId) return { success: false, error: "forbidden" };

  const result = await resolveFlag(
    orgId,
    parsed.data.flagId,
    action,
    fillMissingVat,
    (row) => buildReceivedFromRow(orgId, row),
  );
  refresh();
  switch (result.kind) {
    case "created":
      return { success: true, expenseId: result.expenseId };
    case "resolved":
    case "dismissed":
      return { success: true };
    case "unsupported":
      return { success: false, error: "unsupported", reason: result.reason };
    default:
      return { success: false, error: "not_found" };
  }
}

/** Applies the source (myDATA) total to the expense and settles the flag. */
export async function applySourceValues(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "use_source");
}

/** Keeps the user's own record and settles the flag. */
export async function keepMine(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "keep");
}

/** "It is a duplicate": settles the flag and ignores the received record. */
export async function confirmDuplicate(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "dismiss");
}

/** "Not a duplicate": the received record becomes its own expense. */
export async function notDuplicate(flagId: string): Promise<ActionResult> {
  return settleFlag({ flagId }, "not_duplicate");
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
  const orgId = await authorize();
  const parsed = markNoVatSchema.safeParse({ expenseId });
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!orgId) return { success: false, error: "forbidden" };

  const result = await confirmNoVat(orgId, parsed.data.expenseId);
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
  const orgId = await authorize();
  const parsed = sourceRecordIdSchema.safeParse({ inboundDocumentId: input });
  if (!parsed.success) return { success: false, error: "invalid" };
  if (!orgId) return { success: false, error: "forbidden" };
  return { orgId, inboundDocumentId: parsed.data.inboundDocumentId };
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
