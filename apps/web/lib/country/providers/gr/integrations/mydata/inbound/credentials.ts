import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { decrypt } from "../encryption";
import type { MyDataConfig } from "@opentab/country-gr/mydata";
import { MydataInboundError } from "@opentab/country-gr/mydata";

interface MydataCredentials {
  aadeUserId: string;
  subscriptionKey: string;
  environment: "production" | "sandbox";
}

/** Stored shape: the subscription key is encrypted at rest. */
export function decryptCredentials(raw: unknown): MyDataConfig {
  const cfg = raw as MydataCredentials;
  return {
    aadeUserId: cfg.aadeUserId,
    subscriptionKey: decrypt(cfg.subscriptionKey),
    environment: cfg.environment,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const storedConfigSchema = z.object({
  // Printable ASCII only: the value goes into an HTTP header.
  aadeUserId: z.string().regex(/^[\x20-\x7e]+$/),
  subscriptionKey: z.string().min(1),
  environment: z.enum(["production", "sandbox"]),
});

/** The org's active login as stored for its own country, well formed or not at all. */
async function loadStoredLogin(db: Db, orgId: string) {
  // A non-UUID would make the database throw an error that holds the SQL.
  if (typeof orgId !== "string" || !UUID_PATTERN.test(orgId)) {
    throw new MydataInboundError("no_credentials");
  }
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new MydataInboundError("no_credentials");

  const [row] = await db
    .select({ configJson: countryIntegrationCredentials.configJson })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, orgId),
        eq(countryIntegrationCredentials.countryCode, org.countryCode),
        eq(countryIntegrationCredentials.kind, "mydata"),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  if (!row) throw new MydataInboundError("no_credentials");

  const stored = storedConfigSchema.safeParse(row.configJson);
  if (!stored.success) throw new MydataInboundError("no_credentials");
  return stored.data;
}

/**
 * Loads and decrypts the org's active myDATA credentials for its own country.
 * Every failure (no row, inactive, bad shape, key that does not decrypt,
 * non-ASCII user id) is no_credentials, so nothing about another org or the key
 * leaks.
 */
export async function loadMydataConfig(
  db: Db,
  orgId: string,
): Promise<MyDataConfig> {
  const stored = await loadStoredLogin(db, orgId);
  try {
    return decryptCredentials(stored);
  } catch {
    throw new MydataInboundError("no_credentials");
  }
}

/**
 * `undecryptable`: the stored login is whole, but this server cannot open it,
 * as after a restore with another encryption key.
 */
export type MydataLoginState = "readable" | "unreadable" | "undecryptable";

export async function mydataLoginState(
  db: Db,
  orgId: string,
): Promise<MydataLoginState> {
  let stored;
  try {
    stored = await loadStoredLogin(db, orgId);
  } catch (err) {
    if (err instanceof MydataInboundError) return "unreadable";
    throw err;
  }
  // The three parts of a sealed value: iv, auth tag, data.
  if (stored.subscriptionKey.split(":").length !== 3) return "unreadable";
  try {
    decryptCredentials(stored);
    return "readable";
  } catch {
    return "undecryptable";
  }
}
