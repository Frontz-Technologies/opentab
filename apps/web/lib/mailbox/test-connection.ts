import "server-only";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { mailboxAccounts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { decryptField } from "@/lib/security";
import { throttleTestConnection } from "@/lib/rate-limit";
import { testMailboxSchema, type TestMailboxInput } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { getAccountRow, sameDestination } from "./account";
import { withMailboxClient } from "./connect";
import { clearSyncError } from "./sync-state";
import type {
  MailboxConnection,
  MailboxErrorCode,
  MailboxFolder,
  TestMailboxOutcome,
} from "./types";

const log = createLogger("mailbox");

const connectionFields = z.object(testMailboxSchema.shape);

const TEST_TIMEOUTS = {
  connectTimeoutMs: 15_000,
  socketTimeoutMs: 30_000,
  totalTimeoutMs: 60_000,
};
const MAX_FOLDERS = 500;
const MAX_FOLDER_PATH = 255;

// A pre-save test has no row time, so the last test per org is tracked in
// memory too. Single instance only, which still caps abuse from one server.
const lastTestByOrg = new Map<string, Date>();

function throttled(orgId: string, rowTime: Date | null): boolean {
  const mem = lastTestByOrg.get(orgId) ?? null;
  const latest =
    mem && rowTime ? (mem > rowTime ? mem : rowTime) : (mem ?? rowTime);
  return throttleTestConnection(latest) !== null;
}

type Resolved =
  { ok: true; conn: MailboxConnection } | { ok: false; code: MailboxErrorCode };

/** The posted password, or the stored one when the destination is unchanged. */
function resolveConnection(
  orgId: string,
  data: Omit<MailboxConnection, "orgId" | "password"> & { password: string },
  row: Awaited<ReturnType<typeof getAccountRow>>,
): Resolved {
  if (data.password !== "") return { ok: true, conn: { ...data, orgId } };
  if (!row || !sameDestination(row, data)) {
    return { ok: false, code: "password_required" };
  }
  try {
    return {
      ok: true,
      conn: { ...data, orgId, password: decryptField(row.passwordEncrypted) },
    };
  } catch {
    // Wrong key or damaged value: the user has to enter the password again.
    return { ok: false, code: "password_required" };
  }
}

/**
 * Connects, lists folders with message counts, and closes. Uses the posted
 * password, or the stored one when the field is blank and host, port, security
 * and user match the saved account. Throttled to one test per 15 seconds per
 * org, including before the first save. The server is called with no
 * transaction open: each piece of database work goes through `inOrg`.
 */
export async function testMailboxConnection(
  orgId: string,
  input: TestMailboxInput,
  inOrg: <T>(fn: (db: Db) => Promise<T>) => Promise<T> = (fn) => fn(sharedDb),
): Promise<TestMailboxOutcome> {
  const parsed = connectionFields.safeParse(input);
  if (!parsed.success) return { kind: "error", code: "invalid_input" };

  const row = await inOrg((db) => getAccountRow(orgId, db));
  if (throttled(orgId, row?.lastTestedAt ?? null)) {
    return { kind: "error", code: "throttled" };
  }
  const resolved = resolveConnection(orgId, parsed.data, row);
  if (!resolved.ok) return { kind: "error", code: resolved.code };

  const now = new Date();
  lastTestByOrg.set(orgId, now);
  const outcome = await withMailboxClient(
    resolved.conn,
    TEST_TIMEOUTS,
    async (client): Promise<MailboxFolder[]> => {
      const list = await client.list({ statusQuery: { messages: true } });
      // A folder name longer than the settings accept could not be chosen anyway.
      return list
        .filter((f) => f.path.length <= MAX_FOLDER_PATH)
        .slice(0, MAX_FOLDERS + 1)
        .map((f) => ({
          path: f.path,
          ...(f.specialUse ? { specialUse: f.specialUse } : {}),
          messages: f.status?.messages ?? null,
        }));
    },
  );

  if (row) await inOrg((db) => markTested(db, orgId, row.id, now));
  if (outcome.kind === "error") {
    log.info("mailbox test failed", { code: outcome.code });
    return outcome;
  }
  // The saved login works: the old error is gone. A typed password is not
  // saved yet, so it says nothing about the saved one.
  if (row && parsed.data.password === "" && sameDestination(row, parsed.data)) {
    await inOrg((db) => clearSyncError(orgId, row.id, db));
  }
  log.info("mailbox test ok", { folders: outcome.value.length });
  return {
    kind: "ok",
    folders: outcome.value.slice(0, MAX_FOLDERS),
    truncated: outcome.value.length > MAX_FOLDERS,
  };
}

async function markTested(
  db: Db,
  orgId: string,
  accountId: string,
  at: Date,
): Promise<void> {
  await db
    .update(mailboxAccounts)
    .set({ lastTestedAt: at })
    .where(
      and(eq(mailboxAccounts.id, accountId), eq(mailboxAccounts.orgId, orgId)),
    );
}
