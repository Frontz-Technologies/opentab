import "server-only";
import { and, eq } from "drizzle-orm";
import { mailboxAccounts, type MailboxAccount } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { encryptField, decryptField } from "@/lib/country";
import { saveMailboxSchema, type SaveMailboxInput } from "@/lib/entities";
import { lockOrgWork } from "@/lib/tenancy";
import { assertPublicAddress, UnsafeAddressError } from "@/lib/net-safety";
import { buildEndpoint, isPrivateMailboxAllowed } from "./endpoint";
import { clearSyncError, deleteSyncState, readSyncState } from "./sync-state";
import type {
  MailboxAccountView,
  MailboxConnection,
  SaveMailboxOutcome,
} from "./types";

export async function getAccountRow(
  orgId: string,
  db: Db = sharedDb,
): Promise<MailboxAccount | null> {
  const [row] = await db
    .select()
    .from(mailboxAccounts)
    .where(eq(mailboxAccounts.orgId, orgId));
  return row ?? null;
}

/** True when the organisation has a mailbox and it is switched on. */
export async function isMailboxEnabled(
  orgId: string,
  db: Db = sharedDb,
): Promise<boolean> {
  return (await getAccountRow(orgId, db))?.enabled === true;
}

/**
 * Pauses or resumes the org's mailbox and nothing else. False when it has
 * none. This is the only way `enabled` changes after the mailbox exists.
 */
export async function setMailboxAccountEnabled(
  orgId: string,
  enabled: boolean,
  db: Db = sharedDb,
): Promise<boolean> {
  const updated = await db
    .update(mailboxAccounts)
    .set({ enabled, updatedAt: new Date() })
    .where(eq(mailboxAccounts.orgId, orgId))
    .returning({ id: mailboxAccounts.id });
  return updated.length > 0;
}

/**
 * True when the fields that decide where the stored password is sent are all
 * unchanged. Only then may a blank password mean "keep the stored one".
 */
export function sameDestination(
  row: Pick<MailboxAccount, "host" | "port" | "security" | "username">,
  input: Pick<MailboxConnection, "host" | "port" | "security" | "username">,
): boolean {
  return (
    row.host === input.host &&
    row.port === input.port &&
    row.security === input.security &&
    row.username === input.username
  );
}

/**
 * True when `b` is still the mailbox `a` was: same account, same server and
 * login, same folder. A save that changes any of them ends a run in progress.
 */
export function sameMailbox(
  a: Pick<
    MailboxAccount,
    "id" | "host" | "port" | "security" | "username" | "folder"
  >,
  b: Pick<
    MailboxAccount,
    "id" | "host" | "port" | "security" | "username" | "folder"
  >,
): boolean {
  return (
    a.id === b.id &&
    a.folder === b.folder &&
    a.host === b.host &&
    a.port === b.port &&
    a.security === b.security &&
    a.username === b.username
  );
}

/** Decrypts the stored password. Call only to open a connection. */
export function connectionFromRow(row: MailboxAccount): MailboxConnection {
  return {
    host: row.host,
    port: row.port,
    security: row.security === "starttls" ? "starttls" : "tls",
    username: row.username,
    password: decryptField(row.passwordEncrypted),
  };
}

function toView(
  row: MailboxAccount,
  sync: MailboxAccountView["sync"],
): MailboxAccountView {
  return {
    id: row.id,
    preset: row.preset,
    host: row.host,
    port: row.port,
    security: row.security === "starttls" ? "starttls" : "tls",
    username: row.username,
    hasPassword: true,
    folder: row.folder,
    enabled: row.enabled,
    maxAgeDays: row.maxAgeDays,
    lastTestedAt: row.lastTestedAt,
    savedAt: row.updatedAt,
    sync,
  };
}

/** The settings view of the org's mailbox. Never holds the password. */
export async function getMailboxAccountView(
  orgId: string,
  db: Db = sharedDb,
): Promise<MailboxAccountView | null> {
  const row = await getAccountRow(orgId, db);
  if (!row) return null;
  const state = await readSyncState(orgId, row.id, db);
  return toView(
    row,
    state
      ? {
          lastSuccessAt: state.lastSuccessAt,
          lastError: state.lastError,
          lastCounts: state.lastCountsJson,
        }
      : null,
  );
}

/** The outcome of the DNS look at a mail host. */
export type MailboxHostCheck = "public" | "unsafe";

/**
 * Looks the mail host up and refuses a loopback or private address, as Test
 * does. A name that does not resolve now is allowed: the first read reports
 * it. A network call: never run it inside a transaction.
 */
export async function checkMailboxHost(
  host: string,
): Promise<MailboxHostCheck> {
  try {
    await assertPublicAddress(host, {
      allowPrivate: isPrivateMailboxAllowed(),
    });
  } catch (err) {
    if (err instanceof UnsafeAddressError && err.reason !== "unresolved") {
      return "unsafe";
    }
  }
  return "public";
}

/**
 * Creates or updates the org's single mailbox account. `enabled` only applies
 * to a new mailbox; pause/resume are separate. A blank password keeps the
 * stored one only when host, port, security and user name are unchanged, so a stored
 * password never reaches a different server. A caller that holds a transaction
 * passes `hostCheck` from `checkMailboxHost`, done before the transaction opened;
 * without it the lookup runs here.
 */
export async function saveMailboxAccount(
  orgId: string,
  input: SaveMailboxInput,
  db: Db = sharedDb,
  hostCheck?: MailboxHostCheck,
): Promise<SaveMailboxOutcome> {
  const parsed = saveMailboxSchema.safeParse(input);
  if (!parsed.success) return { kind: "error", code: "invalid_input" };
  const data = parsed.data;

  const endpoint = buildEndpoint(data, {
    allowPrivate: isPrivateMailboxAllowed(),
  });
  if (!endpoint.ok) return { kind: "error", code: endpoint.code };

  if ((hostCheck ?? (await checkMailboxHost(data.host))) === "unsafe") {
    return { kind: "error", code: "unsafe_host" };
  }

  // One save at a time: the read, the "same destination" decision and the
  // write below happen under this lock, also when there is no account yet.
  await lockOrgWork(db, "mailbox", orgId);
  const existing = await getAccountRow(orgId, db);
  const fields = {
    preset: data.preset,
    host: data.host,
    port: data.port,
    security: data.security,
    username: data.username,
    folder: data.folder,
    maxAgeDays: data.maxAgeDays,
    updatedAt: new Date(),
  };

  let saved: MailboxAccount | undefined;
  if (data.password === "") {
    if (!existing || !sameDestination(existing, data)) {
      return { kind: "error", code: "password_required" };
    }
    // The WHERE repeats the destination check, so a concurrent change of the
    // host cannot slip the old password through.
    [saved] = await db
      .update(mailboxAccounts)
      .set(fields)
      .where(
        and(
          eq(mailboxAccounts.orgId, orgId),
          eq(mailboxAccounts.host, existing.host),
          eq(mailboxAccounts.port, existing.port),
          eq(mailboxAccounts.security, existing.security),
          eq(mailboxAccounts.username, existing.username),
        ),
      )
      .returning();
    if (!saved) return { kind: "error", code: "password_required" };
  } else {
    const passwordEncrypted = encryptField(data.password);
    [saved] = await db
      .insert(mailboxAccounts)
      .values({ orgId, ...fields, enabled: data.enabled, passwordEncrypted })
      .onConflictDoUpdate({
        target: mailboxAccounts.orgId,
        set: { ...fields, passwordEncrypted },
      })
      .returning();
  }

  // A different server or user has its own folder numbering: start clean.
  if (existing && !sameDestination(existing, data)) {
    await deleteSyncState(orgId, existing.id, db);
  } else {
    // A save is the answer to an error: the next run shows a new one if the
    // login is still wrong.
    await clearSyncError(orgId, saved.id, db);
  }

  const view = await getMailboxAccountView(orgId, db);
  if (!view || view.id !== saved.id) return { kind: "error", code: "unknown" };
  return { kind: "ok", account: view };
}

/** Removes the mailbox and its sync row (they share no foreign key). */
export async function deleteMailboxAccount(
  orgId: string,
  db: Db = sharedDb,
): Promise<boolean> {
  const row = await getAccountRow(orgId, db);
  if (!row) return false;
  await deleteSyncState(orgId, row.id, db);
  const deleted = await db
    .delete(mailboxAccounts)
    .where(
      and(eq(mailboxAccounts.id, row.id), eq(mailboxAccounts.orgId, orgId)),
    )
    .returning({ id: mailboxAccounts.id });
  return deleted.length > 0;
}
