/**
 * Read-only IMAP account per organisation, for invoices and receipts. Mail host
 * is user input: resolved once, must be a public address unless
 * ALLOW_PRIVATE_MAILBOX_HOSTS=true; connect by that address, cert checks on.
 * Private CA: trust via NODE_EXTRA_CA_CERTS.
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
  checkMailboxHost,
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
export { planMailboxPoll } from "./request";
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
