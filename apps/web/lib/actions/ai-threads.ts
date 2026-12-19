"use server";

import {
  deleteThread,
  listThreads,
  loadThread,
  type LoadedThread,
  type ThreadSummary,
} from "@/lib/ai-threads";
import { threadIdSchema } from "@/lib/entities";
import { getSession } from "@/lib/session";
import { authorize } from "@/lib/permissions";

/** The signed-in user's saved assistant threads, newest first. */
export async function listAiThreads(): Promise<ThreadSummary[]> {
  const session = await getSession();
  if (!session) return [];
  return listThreads(session.org.id, session.user.id);
}

/** One of the signed-in user's threads, or null for any other id. */
export async function loadAiThread(
  input: unknown,
): Promise<LoadedThread | null> {
  const session = await getSession();
  if (!session) return null;
  const parsed = threadIdSchema.safeParse(input);
  if (!parsed.success) return null;
  return loadThread(session.org.id, session.user.id, parsed.data.id);
}

/** Deletes one of the signed-in user's threads. */
export async function deleteAiThread(input: unknown): Promise<{ ok: boolean }> {
  const principal = await authorize("self.manage");
  if (!principal) return { ok: false };
  const parsed = threadIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  return {
    ok: await deleteThread(principal.orgId, principal.userId, parsed.data.id),
  };
}
