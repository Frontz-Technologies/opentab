"use server";

import { revalidatePath } from "next/cache";
import {
  deleteMailboxAccount,
  saveMailboxAccount,
  testMailboxConnection,
  type MailboxFolder,
} from "@/lib/mailbox";
import { saveMailboxSchema, testMailboxSchema } from "@/lib/entities";
import { getSession } from "@/lib/session";
import type { MailboxActionCode } from "./error-message";

/**
 * What the form gets back. Never the input, so the password cannot come back
 * in a result, an error or a redirect.
 */
export type SaveResult = { ok: true } | { ok: false; code: MailboxActionCode };
export type TestResult =
  | { ok: true; folders: MailboxFolder[]; truncated: boolean }
  | { ok: false; code: MailboxActionCode };

const SETTINGS_PATH = "/settings/integrations/mailbox";

/** The org of the signed-in owner or admin, from the session only. */
async function adminOrgId(): Promise<string | null> {
  const session = await getSession();
  if (!session) return null;
  if (session.role !== "owner" && session.role !== "admin") return null;
  return session.org.id;
}

function refresh() {
  revalidatePath(SETTINGS_PATH);
  revalidatePath("/settings/integrations");
  // The notice on the documents page shows the saved error too.
  revalidatePath("/documents");
}

/** Creates or updates the org's mailbox. A blank password keeps the saved one. */
export async function saveMailbox(input: unknown): Promise<SaveResult> {
  const orgId = await adminOrgId();
  if (!orgId) return { ok: false, code: "forbidden" };
  const parsed = saveMailboxSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_input" };

  const outcome = await saveMailboxAccount(orgId, parsed.data);
  if (outcome.kind === "error") return { ok: false, code: outcome.code };
  refresh();
  return { ok: true };
}

/** Connects with the typed values and lists the folders with their counts. */
export async function testMailbox(input: unknown): Promise<TestResult> {
  const orgId = await adminOrgId();
  if (!orgId) return { ok: false, code: "forbidden" };
  const parsed = testMailboxSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_input" };

  const outcome = await testMailboxConnection(orgId, parsed.data);
  if (outcome.kind === "error") return { ok: false, code: outcome.code };
  return { ok: true, folders: outcome.folders, truncated: outcome.truncated };
}

/**
 * Deletes the saved password and stops reading. Documents already created and
 * files already received stay.
 */
export async function disconnectMailbox(): Promise<SaveResult> {
  const orgId = await adminOrgId();
  if (!orgId) return { ok: false, code: "forbidden" };

  await deleteMailboxAccount(orgId);
  refresh();
  return { ok: true };
}
