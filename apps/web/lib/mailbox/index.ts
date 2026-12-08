/**
 * Mailbox module: one read-only IMAP account per organisation, for receiving
 * invoices and receipts by mail.
 *
 * Public surface: provider presets, saving the account (password encrypted,
 * never returned), a safe connection test, and a poll that hands over new
 * messages by UID. Internal to the module: the connection, endpoint and
 * address checks, error mapping and the cursor rules.
 *
 * The mail host is user input. It is resolved once, every answer must be a
 * public address (private ones only with `ALLOW_PRIVATE_MAILBOX_HOSTS=true`),
 * and the connection goes to that address with certificate checks on. A
 * server with a private CA is trusted through `NODE_EXTRA_CA_CERTS`.
 *
 * @example
 *   import { testMailboxConnection, pollMailbox } from "@/lib/mailbox";
 *
 *   const test = await testMailboxConnection(orgId, input);
 *   if (test.kind === "error") show(test.code);
 *
 *   await pollMailbox(orgId, async (message) => {
 *     const part = await message.download("2", { maxBytes: LIMIT + 1 });
 *   });
 */
export { MAILBOX_PRESETS } from "./presets";
export type { MailboxPreset, MailboxCredential } from "./presets";
export {
  saveMailboxAccount,
  getMailboxAccountView,
  deleteMailboxAccount,
  isMailboxEnabled,
  setMailboxAccountEnabled,
} from "./account";
export { testMailboxConnection } from "./test-connection";
export { pollMailbox, resetMailboxCursor } from "./poll";
export { pickAttachmentParts } from "./attachments";
export type { AttachmentPart, PickResult, SkipReason } from "./attachments";
export { readCapped } from "./read-part";
export { sniffFile, safeFileName, cleanName } from "./sniff";
export * from "./limits";
export { mergeCounts, emptyCounts, pushRecentSkipped } from "./tally";
export type { RunCounts, SkippedItem } from "./tally";
export { createMessageHandler } from "./handle-message";
export { OwnSideFault } from "./errors";
export { processMailboxPoll } from "./run";
export { removeExpiredNotInvoiceFiles } from "./expire";
export { processMailboxTick, isMailboxDue } from "./tick";
export { requestMailboxPoll } from "./request";
export type { RequestPollOutcome } from "./request";
export { isPrivateMailboxAllowed } from "./endpoint";
export type {
  MailboxAccountView,
  MailboxErrorCode,
  MailboxFolder,
  MailboxMessage,
  PollOptions,
  PollOutcome,
  SaveMailboxOutcome,
  TestMailboxOutcome,
} from "./types";
