import type { Readable } from "node:stream";
import type { MessageStructureObject } from "imapflow";
import type { RunCounts } from "./tally";

/**
 * Server replies and library messages are never returned or logged: they can
 * echo the user name or internals.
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
  /** Another run of the same mailbox moved the cursor, or it was reset. */
  | "concurrent_run"
  | "unknown";

/** Connection fields shared by the test, the save and the poll. */
export interface MailboxConnection {
  /** Whose mailbox this is: the share of name lookups it may use. */
  orgId: string;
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
  | { kind: "ok"; folders: MailboxFolder[]; truncated: boolean }
  | { kind: "error"; code: MailboxErrorCode };

/** What `pollMailbox` hands over per message. No subject, sender or body. */
export interface MailboxMessage {
  uid: number;
  messageId: string | null;
  date: Date | null;
  /** Null when the server sent none, or one too large or deep to trust. */
  bodyStructure: MessageStructureObject | null;
  /**
   * Past `maxBytes`, bytes drop silently: ask `limit + 1`. End each stream
   * before the next download. Null: no such part.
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
  /**
   * Asked before each message. True ends the run early with the cursor where
   * it is, so the next run continues with the same message.
   */
  shouldStop?: () => boolean | Promise<boolean>;
  /**
   * If it throws, the next run calls it again. Two runs can both call it and
   * the handler, so both must be safe to repeat. Pass no subject or sender on.
   */
  onSkipped?: (info: {
    uid: number;
    date: Date | null;
    /** The safe name of the file the database refused, when it was one. */
    name?: string;
  }) => void | Promise<void>;
  /**
   * Caller keeps this object and mutates it during the run; read once at the
   * end and merged into the saved counts.
   */
  tally?: Partial<RunCounts>;
}

export type PollOutcome =
  | {
      kind: "ok";
      processed: number;
      skipped: number;
      lastUid: number;
      /** True when `shouldStop` ended the run before the last message. */
      stopped?: boolean;
    }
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
  /** Last change of the settings (also set on creation). */
  savedAt: Date;
  sync: {
    lastSuccessAt: Date | null;
    lastError: string | null;
    lastCounts: unknown;
  } | null;
}

export type SaveMailboxOutcome =
  | { kind: "ok"; account: MailboxAccountView }
  | { kind: "error"; code: MailboxErrorCode };
