// The inbox readers as a page runs them: in the organisation's scope, as the
// restricted role, unless the test hands over its own transaction.
import type { Db } from "@opentab/db";
import { db as shared } from "@/lib/db";
import * as inbox from "@/lib/inbox";
import { orgScope } from "./org-scope";

const run = <T>(
  orgId: string,
  db: Db | undefined,
  read: (db: Db) => Promise<T>,
) => (db ? read(db) : orgScope(shared, orgId)(read));

export const listExceptions = (
  orgId: string,
  options: Parameters<typeof inbox.listExceptions>[1] = {},
  db?: Db,
) => run(orgId, db, (tx) => inbox.listExceptions(orgId, options, tx));

/** Every row of the Inbox, page after page. */
export const listInbox = (
  orgId: string,
  options: Omit<Parameters<typeof inbox.listInbox>[1], "page"> = {},
) =>
  run(orgId, undefined, async (tx) => {
    const rows = [];
    for (let page = 1; ; page++) {
      const got = await inbox.listInbox(orgId, { ...options, page }, tx);
      rows.push(...got.rows);
      if (rows.length >= got.total) return rows;
    }
  });

export const describeExceptions = (
  orgId: string,
  rows: Parameters<typeof inbox.describeExceptions>[1],
  afterLink?: Parameters<typeof inbox.describeExceptions>[3],
) =>
  run(orgId, undefined, (tx) =>
    inbox.describeExceptions(orgId, rows, tx, afterLink),
  );

export const countExpenseIssues = (orgId: string) =>
  run(orgId, undefined, (tx) => inbox.countExpenseIssues(orgId, tx));

export const countOpenMailFiles = (orgId: string, now?: Date) =>
  run(orgId, undefined, (tx) => inbox.countOpenMailFiles(orgId, tx, now));

export const getScorecard = (orgId: string, today: string) =>
  run(orgId, undefined, (tx) => inbox.getScorecard(orgId, today, tx));

export const labelTargets = (
  orgId: string,
  targets: Parameters<typeof inbox.labelTargets>[1],
  db?: Db,
) => run(orgId, db, (tx) => inbox.labelTargets(orgId, targets, tx));

export const searchDocuments = (
  orgId: string,
  options: inbox.SearchOptions = {},
  db?: Db,
) => run(orgId, db, (tx) => inbox.searchDocuments(orgId, options, tx));
