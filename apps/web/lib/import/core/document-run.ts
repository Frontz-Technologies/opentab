import type { Db } from "@opentab/db";
import { DocumentConflictError } from "@/lib/books";
import { createLogger } from "@/lib/logging";
import { describeDbError } from "./runner";
import type { ImportMessage } from "./types";

/**
 * Opens one transaction inside the organisation (inOrg of lib/tenancy). A
 * document import calls it once per document, so each commits on its own.
 */
export type OrgWork = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

// Driver codes starting with CONNECT/ECONN/EHOST, plus the Node network errors EPIPE, ETIMEDOUT, ENOTFOUND, EAI_AGAIN and ENETUNREACH.
const CONNECTION_CODES =
  /^(?:CONNECT|ECONN|EHOST)|^(?:EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH)$/;

/**
 * Connection and SQLSTATE errors stop the run, except class 54: that is this
 * document.
 */
function stopsRun(code: string | undefined): boolean {
  if (code === undefined) return false;
  if (CONNECTION_CODES.test(code)) return true;
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return !code.startsWith("54");
}

export type DocumentOutcome<T> =
  | { kind: "written"; value: T }
  | { kind: "refused"; message: ImportMessage }
  | { kind: "stop" };

const log = createLogger("import:documents");

/** A failure that hits every document: the whole batch rolls back. */
export class ImportStopped extends Error {
  constructor() {
    super("The import stopped on a failure that hits every document.");
    this.name = "ImportStopped";
  }
}

/**
 * Retries once on a duplicate, serialization failure or deadlock. A database
 * code can hit every row, so the run stops.
 */
export async function writeImportDocument<T>(args: {
  work: OrgWork;
  write: (tx: Db) => Promise<T>;
  /** The message of a refusal the books or the row explain, else null. */
  refusal: (e: unknown) => ImportMessage | null;
  /** Runs before the retry of a duplicate. */
  onDuplicate?: () => Promise<void>;
  /** Organisation and kind only: rows carry names and tax IDs. */
  context: { orgId: string; kind: string };
}): Promise<DocumentOutcome<T>> {
  const { work, write, context } = args;
  const fail = (e: unknown): DocumentOutcome<T> => {
    const message = args.refusal(e);
    if (message !== null) return { kind: "refused", message };
    const code = describeDbError(e).code;
    const fields = { ...context, name: (e as Error).name, code };
    if (!stopsRun(code)) {
      log.error("import document failed", fields);
      return { kind: "refused", message: { key: "errorDocumentFailed" } };
    }
    log.error("import stopped", fields);
    return { kind: "stop" };
  };
  try {
    return { kind: "written", value: await work(write) };
  } catch (e) {
    const duplicate =
      e instanceof DocumentConflictError && e.code === "duplicate";
    const code = describeDbError(e).code;
    if (!duplicate && code !== "40001" && code !== "40P01") return fail(e);
    try {
      if (duplicate) await args.onDuplicate?.();
      return { kind: "written", value: await work(write) };
    } catch (retry) {
      return fail(retry);
    }
  }
}
