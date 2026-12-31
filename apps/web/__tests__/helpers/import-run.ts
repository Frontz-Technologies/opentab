// A whole import as the wizard runs it: batch by batch through the action.
import type { Mock } from "vitest";
import { users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { runImportBatches } from "@/app/(app)/import/[entity]/run-import";
import {
  buildErrorCsv,
  type ImportTranslator,
} from "@/lib/import/core/error-csv";

const IMPORT_ID = "tmp_00000000-0000-4000-8000-000000000000";

const USER_ID = "user-1";

/** Signs `getSession` in as a member of the organisation, its user row stored. */
export async function signIn(
  db: unknown,
  getSession: Mock,
  orgId: string,
  role = "owner",
) {
  await (db as Db)
    .insert(users)
    .values({ id: USER_ID, email: "importer@example.test", name: "Importer" })
    .onConflictDoNothing();
  getSession.mockResolvedValue({
    org: { id: orgId, countryCode: "GR", defaultCurrency: "EUR" },
    user: { id: USER_ID, locale: "en" },
    role,
  });
}

// The error file holds the message keys; a schema's own text stays as it is.
const asKeys: ImportTranslator = (key, values) =>
  key === "errorSchema" ? String(values?.message) : key;

export async function commitImport(
  args: {
    entityKey: string;
    mapping: Record<string, string | null>;
    skippedByUser?: number[];
    createContacts?: boolean;
    pricesIncludeTax?: boolean;
    numberFormat?: string;
    importId?: string;
  },
  t: ImportTranslator = asKeys,
) {
  const run = await runImportBatches({
    importId: IMPORT_ID,
    skippedByUser: [],
    createContacts: true,
    pricesIncludeTax: false,
    numberFormat: "eu",
    ...args,
  });
  if (!run.ok) return { ok: false as const, error: run.error };
  const { refused, stopped, ...counts } = run.totals;
  return {
    ok: true as const,
    ...counts,
    refused,
    failed: refused.length,
    errorCsv: refused.length ? buildErrorCsv(refused, t) : null,
    stopped,
  };
}
