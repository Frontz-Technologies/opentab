import type { Readable } from "node:stream";
import type { MessageStructureObject } from "imapflow";

/**
 * The only error values that leave the module. Server reply text, banners and
 * library messages are never returned or logged: they can echo the user name
 * or server internals.
 */
export type MailboxErrorCode =
  | "unsafe_host"
  | "invalid_port"
  | "invalid_input"
  | "password_required"
  | "not_configured"
  | "folder_not_found"
  | "connect_failed"
  | "tls_failed"
  | "auth_failed"
  | "timeout"
  | "throttled"
  | "handler_failed"
  | "unknown";

/** Connection fields shared by the test, the save and the poll. */
export interface MailboxConnection {
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  password: string;
}

export interface MailboxFolder {
  path: string;
  specialUse?: string;
  messages: number | null;
}

export type TestMailboxOutcome =
  | { kind: "ok"; folders: MailboxFolder[] }
  | { kind: "error"; code: MailboxErrorCode };

/** What `pollMailbox` hands over per message. No subject, sender or body. */
export interface MailboxMessage {
  uid: number;
  messageId: string | null;
  date: Date | null;
  /** Null when the server sent none, or one too large or deep to trust. */
  bodyStructure: MessageStructureObject | null;
  /**
   * Streams one body part, decoded. `maxBytes` goes straight to the server
   * connection and bytes past it are dropped silently, so a caller that needs
   * a size limit asks for `limit + 1` and treats "more than limit" as too big.
   * Resolves to null when the part is not found. `maxBytes` must be a positive
   * integer. Read each stream to the end (or destroy it) before the next
   * download: the connection serves one at a time.
   */
  download(
    partId: string,
    opts: { maxBytes: number },
  ): Promise<Readable | null>;
}

export interface PollOptions {
  maxMessagesPerRun?: number;
  connectTimeoutMs?: number;
  socketTimeoutMs?: number;
  /** Cap on one whole run after connecting, handler time included. */
  totalTimeoutMs?: number;
}

export type PollOutcome =
  | { kind: "ok"; processed: number; skipped: number; lastUid: number }
  | { kind: "error"; code: MailboxErrorCode };

/** What the settings page may see. Never the password or the ciphertext. */
export interface MailboxAccountView {
  id: string;
  preset: string;
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  hasPassword: true;
  folder: string;
  enabled: boolean;
  maxAgeDays: number;
  lastTestedAt: Date | null;
  sync: {
    lastSuccessAt: Date | null;
    lastError: string | null;
    lastCounts: unknown;
  } | null;
}

export type SaveMailboxOutcome =
  | { kind: "ok"; account: MailboxAccountView }
  | { kind: "error"; code: MailboxErrorCode };
