"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { importNotInvoice } from "@/lib/documents";
import { sourceRecordIdSchema } from "@/lib/entities";
import {
  isMailboxEnabled,
  requestMailboxPoll,
  resetMailboxCursor,
  setMailboxAccountEnabled,
} from "@/lib/mailbox";
import { getSession } from "@/lib/session";

/** What a control gives back: a word the page translates, never raw text. */
export type ControlResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "forbidden"
        | "invalid"
        | "not_configured"
        | "too_soon"
        | "not_found"
        | "unavailable"
        | "unknown";
    };

const FORBIDDEN = { ok: false, code: "forbidden" } as const;

/** The org of the signed-in owner or admin, from the session only. */
async function adminOrgId(): Promise<string | null> {
  const session = await getSession();
  if (!session) return null;
  if (session.role !== "owner" && session.role !== "admin") return null;
  return session.org.id;
}

function refresh() {
  revalidatePath("/settings/integrations/mailbox");
  revalidatePath("/settings/integrations");
}

/** "Read now": asks for a run. At most one a minute. */
export async function readMailboxNow(): Promise<ControlResult> {
  const orgId = await adminOrgId();
  if (!orgId) return FORBIDDEN;
  try {
    const outcome = await requestMailboxPoll(orgId);
    refresh();
    return outcome === "queued" ? { ok: true } : { ok: false, code: outcome };
  } catch {
    // The queue did not take the job (for example, it is not reachable).
    return { ok: false, code: "unavailable" };
  }
}

/**
 * Least time between two re-reads of one organisation. Kept in memory, so
 * each app instance counts on its own.
 */
const REREAD_GAP_MS = 60 * 1000;
const lastReread = new Map<string, number>();

/**
 * "Re-read the folder": starts the first-read window again and gives mails
 * that failed another try. Mails already received are not created twice.
 */
export async function rereadMailboxFolder(): Promise<ControlResult> {
  const orgId = await adminOrgId();
  if (!orgId) return FORBIDDEN;
  const last = lastReread.get(orgId);
  if (last !== undefined && Date.now() - last < REREAD_GAP_MS) {
    return { ok: false, code: "too_soon" };
  }
  // A paused mailbox never runs, so there is nothing to start again.
  const done =
    (await isMailboxEnabled(orgId)) && (await resetMailboxCursor(orgId));
  if (done) lastReread.set(orgId, Date.now());
  refresh();
  return done ? { ok: true } : { ok: false, code: "not_configured" };
}

/** Pause or resume. The saved password and destination stay as they are. */
export async function setMailboxEnabled(
  enabled: unknown,
): Promise<ControlResult> {
  const orgId = await adminOrgId();
  if (!orgId) return FORBIDDEN;
  const parsed = z.boolean().safeParse(enabled);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const done = await setMailboxAccountEnabled(orgId, parsed.data);
  refresh();
  return done ? { ok: true } : { ok: false, code: "not_configured" };
}

/** "Import anyway": a file judged not to be an invoice becomes a to-do. */
export async function importNotInvoiceFile(
  input: unknown,
): Promise<ControlResult> {
  const orgId = await adminOrgId();
  if (!orgId) return FORBIDDEN;
  const parsed = sourceRecordIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };

  const done = await importNotInvoice(orgId, parsed.data.inboundDocumentId);
  refresh();
  revalidatePath("/documents");
  return done ? { ok: true } : { ok: false, code: "not_found" };
}
