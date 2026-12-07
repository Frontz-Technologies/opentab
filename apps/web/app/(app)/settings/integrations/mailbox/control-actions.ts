"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { importNotInvoice } from "@/lib/documents";
import { sourceRecordIdSchema, type SaveMailboxInput } from "@/lib/entities";
import {
  getMailboxAccountView,
  requestMailboxPoll,
  resetMailboxCursor,
  saveMailboxAccount,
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
    return { ok: false, code: "unknown" };
  }
}

/** A re-read may start at most this often per organisation (one instance). */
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
  lastReread.set(orgId, Date.now());
  const done = await resetMailboxCursor(orgId);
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
  const view = await getMailboxAccountView(orgId);
  if (!view) return { ok: false, code: "not_configured" };

  const saved = await saveMailboxAccount(orgId, {
    preset: view.preset as SaveMailboxInput["preset"],
    host: view.host,
    port: view.port,
    security: view.security,
    username: view.username,
    password: "",
    folder: view.folder,
    maxAgeDays: view.maxAgeDays,
    enabled: parsed.data,
  });
  refresh();
  return saved.kind === "ok" ? { ok: true } : { ok: false, code: "unknown" };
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
