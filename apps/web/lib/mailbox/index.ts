/**
 * Read-only IMAP account per organisation, for invoices and receipts. Mail host
 * is user input: resolved once, must be a public address unless
 * ALLOW_PRIVATE_MAILBOX_HOSTS=true; connect by that address, cert checks on.
 * Private CA: trust via NODE_EXTRA_CA_CERTS.
 *
 * @example
 *   import { testMailboxConnection, pollMailbox } from "@/lib/mailbox";
 *
 *   const test = await testMailboxConnection(orgId, input, inOrg);
 *   if (test.kind === "error") show(test.code);
 *
 *   await pollMailbox(inOrg, orgId, async (message) => {
 *     const part = await message.download("2", { maxBytes: LIMIT + 1 });
 *   });
 */
export { MAILBOX_PRESETS } from "./presets";
export {
  saveMailboxAccount,
  checkMailboxHost,
  getMailboxAccountView,
  deleteMailboxAccount,
  isMailboxEnabled,
  setMailboxAccountEnabled,
} from "./account";
export { testMailboxConnection } from "./test-connection";
export { pollMailbox, resetMailboxCursor } from "./poll";
export * from "./limits";
export { OwnSideFault } from "./errors";
export { processMailboxPoll } from "./run";
export { processMailboxTick } from "./tick";
export { planMailboxPoll } from "./request";
export type { MailboxErrorCode, MailboxMessage } from "./types";
