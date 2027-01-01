import {
  pgTable,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  pgEnum,
} from "drizzle-orm/pg-core";

// Accounting classification for expense groups. Drives P&L grouping and
// VAT-report splits (input VAT on purchases vs. operating); GL routing later.
export const expenseGroupTypeEnum = pgEnum("expense_group_type", [
  "operating_expense",
  "purchase",
  "asset",
  "other",
]);

export const expenseGroups = pgTable("expense_group", {
  code: varchar("code", { length: 30 }).primaryKey(),
  nameEn: varchar("name_en", { length: 100 }).notNull(),
  nameEs: varchar("name_es", { length: 100 }),
  nameEl: varchar("name_el", { length: 100 }),
  nameDe: varchar("name_de", { length: 100 }),
  descriptionEn: text("description_en"),
  icon: varchar("icon", { length: 50 }),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  type: expenseGroupTypeEnum("type").notNull().default("operating_expense"),
  typeColor: varchar("type_color", { length: 7 }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type ExpenseGroup = typeof expenseGroups.$inferSelect;
export type NewExpenseGroup = typeof expenseGroups.$inferInsert;
export type ExpenseGroupType = (typeof expenseGroupTypeEnum.enumValues)[number];
