import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";

/** The `document.origin` of a bill made from a source record. */
export const SOURCE_RECORD_ORIGINS: string[] = ["integration", "mailbox"];

export const isSourceRecordOrigin = (origin: string) =>
  SOURCE_RECORD_ORIGINS.includes(origin);

/** Received sources: transmitted records are our own side. */
const RECEIVED_SOURCES: string[] = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MAILBOX,
];

/** Whether a record from this source is a received document that may become an expense. */
export const canBecomeExpense = (recordSource: string) =>
  RECEIVED_SOURCES.includes(recordSource);
