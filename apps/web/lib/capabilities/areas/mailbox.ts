import { z } from "zod";
import {
  deleteMailboxAccount,
  planMailboxPoll,
  resetMailboxCursor,
  saveMailboxAccount,
  setMailboxAccountEnabled,
  testMailboxConnection,
  isMailboxEnabled,
  type MailboxErrorCode,
} from "@/lib/mailbox";
import { enqueueMailboxPoll } from "@/lib/jobs";
import { saveMailboxSchema, testMailboxSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, type CapabilityErrorCode } from "../core/errors";

const mailboxEntity = defineEntity({
  name: "mailbox",
  title: "Mailbox",
  description: "The organisation's IMAP mailbox that brings in invoices.",
  singleton: true,
});

const PAGES = ["/settings/integrations/mailbox", "/settings/integrations"];

/** What each module code means to a caller; the form translates the reason. */
const CODES: Record<MailboxErrorCode, [CapabilityErrorCode, string]> = {
  unsafe_host: ["invalid_input", "The mail server address is not allowed."],
  invalid_port: ["invalid_input", "The mail server port is not allowed."],
  invalid_input: ["invalid_input", "The mailbox details are not valid."],
  password_required: ["invalid_input", "A password is required."],
  not_configured: ["invalid_state", "No mailbox is set up."],
  folder_not_found: ["invalid_input", "The mail folder was not found."],
  connect_failed: ["external_failed", "The mail server could not be reached."],
  tls_failed: ["external_failed", "The secure connection failed."],
  auth_failed: ["external_failed", "The mail server refused the login."],
  timeout: ["external_failed", "The mail server did not answer in time."],
  throttled: ["unavailable", "Tested too recently. Try again shortly."],
  handler_failed: ["internal", "The mailbox could not be read."],
  concurrent_run: ["unavailable", "A read is already running."],
  unknown: ["internal", "The mailbox action failed."],
};

/**
 * A failure with a fixed reason word in `issues`; the screen translates it.
 * The message never holds input, so no password can come back.
 */
export function reasonError(
  code: CapabilityErrorCode,
  message: string,
  reason: string,
) {
  return new CapabilityError(code, message, {
    issues: [{ path: "reason", message: reason }],
  });
}

function mailboxFailure(code: MailboxErrorCode) {
  const [kind, message] = CODES[code] ?? CODES.unknown;
  return reasonError(kind, message, code);
}

const saveMailbox = defineCapability({
  name: "save_mailbox",
  entity: "mailbox",
  operation: "update",
  effect: "write",
  title: "Save mailbox",
  description:
    "Creates or replaces the mailbox settings. A blank password keeps the saved one while the server and login are unchanged.",
  input: saveMailboxSchema,
  output: z.object({ id: z.uuid() }),
  // The input holds a password: web only, and the output holds none.
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => [...PAGES, "/inbox"],
  handler: async (ctx, input) => {
    const outcome = await saveMailboxAccount(
      ctx.principal.orgId,
      input,
      ctx.db,
    );
    if (outcome.kind === "error") throw mailboxFailure(outcome.code);
    return { id: outcome.account.id };
  },
});

const testMailbox = defineCapability({
  name: "test_mailbox_connection",
  entity: "mailbox",
  operation: "act",
  action: "test_connection",
  target: "entity",
  effect: "read",
  title: "Test mailbox connection",
  description:
    "Connects with the given details and lists the folders with their message counts.",
  input: testMailboxSchema,
  output: z.object({
    folders: z.array(
      z.object({
        path: z.string(),
        specialUse: z.string().optional(),
        messages: z.number().nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
  risk: "R0",
  permission: "settings.manage",
  // The input holds a password: web only.
  surfaces: ["web"],
  // Calls the mail server, so no transaction stays open meanwhile.
  db: "none",
  handler: async (ctx, input) => {
    const outcome = await testMailboxConnection(
      ctx.principal.orgId,
      input,
      ctx.inOrg,
    );
    if (outcome.kind === "error") throw mailboxFailure(outcome.code);
    return { folders: outcome.folders, truncated: outcome.truncated };
  },
});

const disconnectMailbox = defineCapability({
  name: "delete_mailbox",
  entity: "mailbox",
  operation: "delete",
  effect: "write",
  title: "Disconnect mailbox",
  description:
    "Deletes the saved password and stops reading. Documents already created and files already received stay.",
  input: z.object({}).strict(),
  output: z.object({ deleted: z.boolean() }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web", "agent"],
  revalidate: () => [...PAGES, "/inbox"],
  handler: async (ctx) => ({
    deleted: await deleteMailboxAccount(ctx.principal.orgId, ctx.db),
  }),
});

const readNow = defineCapability({
  name: "read_mailbox_now",
  entity: "mailbox",
  operation: "act",
  action: "read_now",
  target: "entity",
  effect: "write",
  title: "Read the mailbox now",
  description: "Asks for a read of the mailbox. At most one a minute.",
  input: z.object({}).strict(),
  output: z.object({ queued: z.literal(true) }),
  risk: "R1",
  permission: "settings.manage",
  surfaces: ["web", "agent"],
  revalidate: () => PAGES,
  handler: async (ctx) => {
    const orgId = ctx.principal.orgId;
    const plan = await planMailboxPoll(ctx.db, orgId, ctx.now());
    if (plan.outcome === "too_soon") {
      throw reasonError("unavailable", "Read a minute ago.", "too_soon");
    }
    if (plan.outcome !== "queued") {
      throw reasonError("invalid_state", "No mailbox is on.", "not_configured");
    }
    const { accountId } = plan;
    ctx.afterCommit(async () => {
      try {
        await enqueueMailboxPoll(orgId, accountId);
      } catch {
        // The queue did not take the job (for example, it is not reachable).
        throw reasonError(
          "external_failed",
          "The read could not be queued.",
          "unavailable",
        );
      }
    });
    return { queued: true as const };
  },
});

/**
 * Least time between two re-reads of one organisation. Kept in memory, so
 * each app instance counts on its own.
 */
const REREAD_GAP_MS = 60 * 1000;
const lastReread = new Map<string, number>();

const rereadFolder = defineCapability({
  name: "reread_mailbox_folder",
  entity: "mailbox",
  operation: "act",
  action: "reread",
  target: "entity",
  effect: "write",
  title: "Re-read the mailbox folder",
  description:
    "Starts the first-read window again and gives mails that failed another try. Mails already received are not created twice.",
  input: z.object({}).strict(),
  output: z.object({ reset: z.literal(true) }),
  risk: "R1",
  permission: "settings.manage",
  surfaces: ["web", "agent"],
  revalidate: () => PAGES,
  handler: async (ctx) => {
    const orgId = ctx.principal.orgId;
    const last = lastReread.get(orgId);
    if (last !== undefined && ctx.now().getTime() - last < REREAD_GAP_MS) {
      throw reasonError("unavailable", "Re-read a minute ago.", "too_soon");
    }
    // A paused mailbox never runs, so there is nothing to start again.
    const done =
      (await isMailboxEnabled(orgId, ctx.db)) &&
      (await resetMailboxCursor(orgId, ctx.db));
    if (!done) {
      throw reasonError("invalid_state", "No mailbox is on.", "not_configured");
    }
    const at = ctx.now().getTime();
    ctx.afterCommit(() => void lastReread.set(orgId, at));
    return { reset: true as const };
  },
});

const setEnabled = defineCapability({
  name: "set_mailbox_enabled",
  entity: "mailbox",
  operation: "act",
  action: "set_enabled",
  target: "entity",
  effect: "write",
  title: "Pause or resume the mailbox",
  description:
    "Pauses or resumes reading. The saved password and destination stay as they are.",
  input: z.object({ enabled: z.boolean() }).strict(),
  output: z.object({ enabled: z.boolean() }),
  risk: "R1",
  permission: "settings.manage",
  surfaces: ["web", "agent"],
  revalidate: () => PAGES,
  handler: async (ctx, { enabled }) => {
    const done = await setMailboxAccountEnabled(
      ctx.principal.orgId,
      enabled,
      ctx.db,
    );
    if (!done) {
      throw reasonError(
        "invalid_state",
        "No mailbox is set up.",
        "not_configured",
      );
    }
    return { enabled };
  },
});

export const mailboxArea = {
  entities: [mailboxEntity],
  capabilities: [
    saveMailbox,
    testMailbox,
    disconnectMailbox,
    readNow,
    rereadFolder,
    setEnabled,
  ],
};
