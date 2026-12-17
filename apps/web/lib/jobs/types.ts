// Queue names — enumerated so a typo at a queue.add() / Worker() call
// site is a compile error rather than a silently-dropped job.
export const QUEUE = {
  CLEANUP_TEMP_FILES: "cleanup-temp-files",
  DELETE_EXPENSE_FILES: "delete-expense-files",
  BACKUP: "backup",
  FX_PREWARM_RATES: "fx-prewarm-rates",
  FX_PRUNE_CACHE: "fx-prune-cache",
  BUILD_ACCOUNTANT_PACKAGE: "build-accountant-package",
  MYDATA_SYNC: "mydata-sync",
  DOCUMENT_FETCH: "document-fetch",
  PROCESS_SOURCE_RECORD: "process-source-record",
  MAILBOX_POLL_TICK: "mailbox-poll-tick",
  MAILBOX_POLL: "mailbox-poll",
  MYDATA_RECONCILE: "mydata-reconcile",
  OUTBOX_DRAIN: "outbox-drain",
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

// Payload shape per queue. Add a new entry when adding a new queue;
// the `enqueue<Q>` helper picks the matching shape via this map.
export interface JobPayloadMap {
  [QUEUE.CLEANUP_TEMP_FILES]: { ageHours: number };
  [QUEUE.DELETE_EXPENSE_FILES]: {
    orgId: string;
    expenseId: string;
    filePaths: string[];
  };
  [QUEUE.BACKUP]: Record<string, never>;
  [QUEUE.FX_PREWARM_RATES]: Record<string, never>;
  [QUEUE.FX_PRUNE_CACHE]: { olderThanDays: number };
  [QUEUE.BUILD_ACCOUNTANT_PACKAGE]: { orgId: string; packageId: string };
  [QUEUE.DOCUMENT_FETCH]: Record<string, never>;
  [QUEUE.MYDATA_SYNC]: { orgId: string; trigger: MydataSyncTrigger };
  [QUEUE.PROCESS_SOURCE_RECORD]: { orgId: string; inboundDocumentId: string };
  [QUEUE.MAILBOX_POLL_TICK]: Record<string, never>;
  [QUEUE.MAILBOX_POLL]: { orgId: string };
  [QUEUE.MYDATA_RECONCILE]: Record<string, never>;
  [QUEUE.OUTBOX_DRAIN]: Record<string, never>;
}

// "continue" is the follow-up of a run that stopped at its page cap.
export type MydataSyncTrigger = "schedule" | "manual" | "continue";

export type JobPayload<Q extends QueueName> = JobPayloadMap[Q];
