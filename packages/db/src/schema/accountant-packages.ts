import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  bigint,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { users } from "./users";

export const ACCOUNTANT_PACKAGE_STATUS = {
  BUILDING: "building",
  READY: "ready",
  FAILED: "failed",
} as const;

export type AccountantPackageStatus =
  (typeof ACCOUNTANT_PACKAGE_STATUS)[keyof typeof ACCOUNTANT_PACKAGE_STATUS];

/**
 * A ZIP of one month's issued and received documents for the accountant.
 * The share columns are filled by the share-link feature; building a
 * package leaves them null.
 */
export const accountantPackages = pgTable(
  "accountant_package",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    // YYYY-MM
    period: varchar("period", { length: 7 }).notNull(),
    status: varchar("status", { length: 20 })
      .notNull()
      .default(ACCOUNTANT_PACKAGE_STATUS.BUILDING),
    // Storage key of the built ZIP: <orgId>/packages/<id>.zip
    filePath: text("file_path"),
    fileSize: bigint("file_size", { mode: "number" }),
    entryCount: integer("entry_count"),
    missingCount: integer("missing_count"),
    shareTokenHash: varchar("share_token_hash", { length: 64 }),
    shareExpiresAt: timestamp("share_expires_at"),
    shareRevokedAt: timestamp("share_revoked_at"),
    shareAccessCount: integer("share_access_count").notNull().default(0),
    // Kept when the user is deleted, like activities.user_id: the package
    // belongs to the organisation, not to its creator.
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at"),
  },
  (table) => [
    index("accountant_package_org_period_idx").on(table.orgId, table.period),
    uniqueIndex("accountant_package_share_token_hash_idx")
      .on(table.shareTokenHash)
      .where(sql`${table.shareTokenHash} IS NOT NULL`),
    // One build at a time per org and month: a double click cannot start two.
    uniqueIndex("accountant_package_building_idx")
      .on(table.orgId, table.period)
      .where(sql`${table.status} = 'building'`),
  ],
);

export type AccountantPackage = typeof accountantPackages.$inferSelect;
export type NewAccountantPackage = typeof accountantPackages.$inferInsert;
