import { createDb, type Db } from "@opentab/db";

let pool: Db | undefined;

/**
 * The URL of the system role (`opentab_system`, bypasses row-level security).
 * Until the app runs as its own role it falls back to DATABASE_URL; enforcement
 * PR E1 removes that fallback. Backups dump through it too.
 */
export function systemDatabaseUrl(): string | undefined {
  return process.env.SYSTEM_DATABASE_URL || process.env.DATABASE_URL;
}

/** The system role's connection. Only `system.ts` reads it. */
export function systemDb(): Db {
  pool ??= createDb(systemDatabaseUrl()!);
  return pool;
}
