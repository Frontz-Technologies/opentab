import type { IntegrationSyncTrigger } from "@opentab/country-kit";

// Queue names — enumerated so a typo at a queue.add() / Worker() call
// site is a compile error rather than a silently-dropped job.
export const QUEUE = {
  CLEANUP_TEMP_FILES: "cleanup-temp-files",
  DELETE_STORED_FILES: "delete-stored-files",
  SWEEP_FILES: "sweep-files",
  BACKUP: "backup",
  FX_PREWARM_RATES: "fx-prewarm-rates",
  FX_PRUNE_CACHE: "fx-prune-cache",
  BUILD_ACCOUNTANT_PACKAGE: "build-accountant-package",
  INTEGRATION_SYNC: "integration-sync",
  INTEGRATION_RECONCILE: "integration-reconcile",
  // Names an earlier release used. Nothing runs on them; they are read only to
  // remove the schedulers left in Redis. Delete with that clean-up.
  MYDATA_SYNC: "mydata-sync",
  MYDATA_RECONCILE: "mydata-reconcile",
  DOCUMENT_FETCH: "document-fetch",
  PROCESS_SOURCE_RECORD: "process-source-record",
  MAILBOX_POLL_TICK: "mailbox-poll-tick",
  MAILBOX_POLL: "mailbox-poll",
  OUTBOX_DRAIN: "outbox-drain",
  SEND_DOCUMENT: "send-document",
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

// Payload shape per queue. Add a new entry when adding a new queue;
// the `enqueue<Q>` helper picks the matching shape via this map.
interface JobPayloadMap {
  [QUEUE.CLEANUP_TEMP_FILES]: { ageHours: number };
  [QUEUE.DELETE_STORED_FILES]: {
    orgId: string;
    /** What gave the files up, for the log: a file row or the organisation. */
    ownerId: string;
    filePaths: string[];
  };
  [QUEUE.BACKUP]: Record<string, never>;
  [QUEUE.SWEEP_FILES]: Record<string, never>;
  [QUEUE.FX_PREWARM_RATES]: Record<string, never>;
  [QUEUE.FX_PRUNE_CACHE]: { olderThanDays: number };
  [QUEUE.BUILD_ACCOUNTANT_PACKAGE]: { orgId: string; packageId: string };
  [QUEUE.DOCUMENT_FETCH]: Record<string, never>;
  [QUEUE.INTEGRATION_SYNC]: {
    orgId: string;
    kind: string;
    trigger: IntegrationSyncTrigger;
  };
  [QUEUE.INTEGRATION_RECONCILE]: Record<string, never>;
  [QUEUE.MYDATA_SYNC]: { orgId: string; trigger: IntegrationSyncTrigger };
  [QUEUE.PROCESS_SOURCE_RECORD]: { orgId: string; inboxItemId: string };
  [QUEUE.MAILBOX_POLL_TICK]: Record<string, never>;
  [QUEUE.MAILBOX_POLL]: { orgId: string };
  [QUEUE.MYDATA_RECONCILE]: Record<string, never>;
  [QUEUE.OUTBOX_DRAIN]: Record<string, never>;
  [QUEUE.SEND_DOCUMENT]: {
    orgId: string;
    documentId: string;
    userId: string | null;
    task: "send" | "cancel";
  };
}

export type { IntegrationSyncTrigger };

export type JobPayload<Q extends QueueName> = JobPayloadMap[Q];
