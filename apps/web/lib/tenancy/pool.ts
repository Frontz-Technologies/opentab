import { createDb } from "@opentab/db";
import { guardSharedDb } from "./db-guard";

/**
 * The application's connection pool. Tenant transactions open on it; in test
 * and dev it is behind the shared-db guard, so code that skips `inOrg` fails.
 */
export const appDb = guardSharedDb(createDb(process.env.DATABASE_URL!));
