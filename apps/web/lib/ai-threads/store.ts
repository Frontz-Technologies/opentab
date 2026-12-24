// Server-only: talks to the database. Every query is scoped by both the
// organisation and the user, so a thread is private to the person who made it.
import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import { aiChatThreads } from "@opentab/db/schema";
import type { UIMessage } from "ai";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { AI_THREAD_LIMITS } from "./limits";
import type {
  LoadedThread,
  SaveResult,
  ThreadSummary,
  VersionedThread,
} from "./types";

function ownedBy(orgId: string, userId: string, id: string) {
  return and(
    eq(aiChatThreads.id, id),
    eq(aiChatThreads.orgId, orgId),
    eq(aiChatThreads.userId, userId),
  );
}

function parseMessages(json: string): UIMessage[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as UIMessage[]) : null;
  } catch {
    return null;
  }
}

/** A thread of this user in this organisation, or null. */
export async function loadThread(
  orgId: string,
  userId: string,
  id: string,
  db: Db = sharedDb,
): Promise<LoadedThread | null> {
  const thread = await loadThreadVersioned(orgId, userId, id, db);
  return (
    thread && { id: thread.id, title: thread.title, messages: thread.messages }
  );
}

/**
 * Like `loadThread`, plus the stored text, to pass back to `saveThread` as
 * `expectedVersion` so two requests cannot both build on the same state.
 */
export async function loadThreadVersioned(
  orgId: string,
  userId: string,
  id: string,
  db: Db = sharedDb,
): Promise<VersionedThread | null> {
  const [row] = await db
    .select({
      id: aiChatThreads.id,
      title: aiChatThreads.title,
      messagesJson: aiChatThreads.messagesJson,
    })
    .from(aiChatThreads)
    .where(ownedBy(orgId, userId, id))
    .limit(1);
  if (!row) return null;
  const messages = parseMessages(row.messagesJson);
  if (!messages) return null;
  return { id: row.id, title: row.title, messages, version: row.messagesJson };
}

/** This user's threads in this organisation, newest first. */
export async function listThreads(
  orgId: string,
  userId: string,
  db: Db = sharedDb,
): Promise<ThreadSummary[]> {
  const rows = await db
    .select({
      id: aiChatThreads.id,
      title: aiChatThreads.title,
      updatedAt: aiChatThreads.updatedAt,
    })
    .from(aiChatThreads)
    .where(
      and(eq(aiChatThreads.orgId, orgId), eq(aiChatThreads.userId, userId)),
    )
    .orderBy(desc(aiChatThreads.updatedAt))
    .limit(AI_THREAD_LIMITS.maxThreads);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/**
 * Creates an empty thread with a caller-chosen id; prunes oldest past cap.
 * Returns false if the id is taken, without revealing the owner.
 */
export async function createThread(
  orgId: string,
  userId: string,
  id: string,
  title: string,
  db: Db = sharedDb,
): Promise<boolean> {
  const inserted = await db
    .insert(aiChatThreads)
    .values({ id, orgId, userId, title, messagesJson: "[]" })
    .onConflictDoNothing({ target: aiChatThreads.id })
    .returning({ id: aiChatThreads.id });
  if (inserted.length === 0) return false;

  const keep = db
    .select({ id: aiChatThreads.id })
    .from(aiChatThreads)
    .where(
      and(eq(aiChatThreads.orgId, orgId), eq(aiChatThreads.userId, userId)),
    )
    .orderBy(desc(aiChatThreads.updatedAt))
    .limit(AI_THREAD_LIMITS.maxThreads);
  await db
    .delete(aiChatThreads)
    .where(
      and(
        eq(aiChatThreads.orgId, orgId),
        eq(aiChatThreads.userId, userId),
        notInArray(aiChatThreads.id, keep),
      ),
    );
  return true;
}

/**
 * Replaces the messages of one of this user's threads. expectedVersion: writes
 * only if stored text matches, else conflict.
 */
export async function saveThread(
  orgId: string,
  userId: string,
  id: string,
  messages: UIMessage[],
  expectedVersion?: string,
  db: Db = sharedDb,
): Promise<SaveResult> {
  const json = JSON.stringify(messages);
  if (
    messages.length > AI_THREAD_LIMITS.hardMaxMessages ||
    Buffer.byteLength(json, "utf8") > AI_THREAD_LIMITS.hardMaxJsonBytes
  )
    return "too_large";
  const updated = await db
    .update(aiChatThreads)
    .set({ messagesJson: json, updatedAt: sql`now()` })
    .where(
      and(
        ownedBy(orgId, userId, id),
        expectedVersion === undefined
          ? undefined
          : eq(aiChatThreads.messagesJson, expectedVersion),
      ),
    )
    .returning({ id: aiChatThreads.id });
  if (updated.length > 0) return "saved";
  return expectedVersion === undefined ? "not_found" : "conflict";
}

/** Deletes one of this user's threads. False when there was none. */
export async function deleteThread(
  orgId: string,
  userId: string,
  id: string,
  db: Db = sharedDb,
): Promise<boolean> {
  const deleted = await db
    .delete(aiChatThreads)
    .where(ownedBy(orgId, userId, id))
    .returning({ id: aiChatThreads.id });
  return deleted.length > 0;
}
