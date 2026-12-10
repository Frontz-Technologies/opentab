"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  MydataIntegration,
  encrypt,
  getSyncStatus,
  isValidStartDate,
  setStartDate,
  onMydataCredentialsRemoved,
  onMydataCredentialsSaved,
} from "@/lib/country/providers/gr/integrations/mydata";
import { createLogger } from "@/lib/logging";
import { MYDATA_SETTINGS_PATH } from "./paths";
import { throttleTestConnection } from "@/lib/country/test-connection-throttle";

const log = createLogger("country-integration-credentials");

const GR = "GR";
const MYDATA = "mydata";

interface MydataCredConfig {
  aadeUserId: string;
  subscriptionKey: string;
  environment: "production" | "sandbox";
}

const credentialsSchema = z.object({
  aadeUserId: z.string().min(1).max(100),
  subscriptionKey: z.string().min(1),
  environment: z.enum(["sandbox", "production"]),
  // Only used by the first save: later changes go through saveStartDate.
  startDate: z.string().optional(),
});

function grMydataFilter(orgId: string) {
  return and(
    eq(countryIntegrationCredentials.orgId, orgId),
    eq(countryIntegrationCredentials.countryCode, GR),
    eq(countryIntegrationCredentials.kind, MYDATA),
  );
}

export async function saveMyDataCredentials(formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  const parsed = credentialsSchema.safeParse({
    aadeUserId: formData.get("aadeUserId"),
    subscriptionKey: formData.get("subscriptionKey"),
    environment: formData.get("environment"),
    startDate: formData.get("startDate") ?? undefined,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const { aadeUserId, subscriptionKey, environment, startDate } = parsed.data;
  if (
    startDate &&
    !isValidStartDate(startDate, new Date().toISOString().slice(0, 10))
  ) {
    const t = await getTranslations("integrations.mydata.sync");
    return { success: false, error: { startDate: [t("startDateInvalid")] } };
  }
  const encryptedKey = encrypt(subscriptionKey);

  const [existing] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(grMydataFilter(session.org.id));

  const configJson: MydataCredConfig = {
    aadeUserId,
    subscriptionKey: encryptedKey,
    environment,
  };

  if (existing) {
    // Defence-in-depth: pair the id check with orgId so every
    // mutation carries the org scope, not just the preceding SELECT.
    await db
      .update(countryIntegrationCredentials)
      .set({
        configJson,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(countryIntegrationCredentials.id, existing.id),
          eq(countryIntegrationCredentials.orgId, session.org.id),
        ),
      );
    log.info("credentials updated", {
      orgId: session.org.id,
      kind: MYDATA,
      environment,
    });
  } else {
    await db.insert(countryIntegrationCredentials).values({
      orgId: session.org.id,
      countryCode: GR,
      kind: MYDATA,
      configJson,
    });
    log.info("credentials created", {
      orgId: session.org.id,
      kind: MYDATA,
      environment,
    });
  }

  // The first run uses the chosen date, so it is written before scheduling.
  if (!existing && startDate) {
    await setStartDate(session.org.id, startDate).catch((err) =>
      log.warn("could not set the start date", {
        orgId: session.org.id,
        errorMessage: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // Never throws: Redis down must not fail the save.
  await onMydataCredentialsSaved(session.org.id);

  revalidatePath(MYDATA_SETTINGS_PATH);
  return { success: true };
}

export async function testMyDataConnection() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(grMydataFilter(session.org.id));

  if (!cred) {
    log.warn("test-connection: no credentials found", {
      orgId: session.org.id,
      kind: MYDATA,
    });
    return { success: false, error: "No credentials found" };
  }

  const throttleError = throttleTestConnection(cred.lastValidatedAt);
  if (throttleError) return { success: false, error: throttleError };

  const done = log.time("test-connection");
  const result = await MydataIntegration.validateCredentials!(
    cred.configJson as Record<string, unknown>,
    { orgId: session.org.id },
  );
  done("test-connection finished", {
    orgId: session.org.id,
    kind: MYDATA,
    ok: result.ok,
  });

  if (result.ok) {
    // Defence-in-depth: scope the lastValidatedAt update by orgId
    // even though `cred` was just selected with orgId already.
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(countryIntegrationCredentials.id, cred.id),
          eq(countryIntegrationCredentials.orgId, session.org.id),
        ),
      );
    revalidatePath(MYDATA_SETTINGS_PATH);
    return { success: true };
  }

  return {
    success: false,
    error: result.errors?.join("; ") ?? "Validation failed",
  };
}

export async function deleteMyDataCredentials() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  await db
    .delete(countryIntegrationCredentials)
    .where(grMydataFilter(session.org.id));

  log.info("credentials deleted", { orgId: session.org.id, kind: MYDATA });

  await onMydataCredentialsRemoved(session.org.id);

  revalidatePath(MYDATA_SETTINGS_PATH);
  return { success: true };
}

export async function getMyDataCredentialsStatus() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(grMydataFilter(session.org.id));

  if (!cred) return null;

  const cfg = cred.configJson as MydataCredConfig;

  return {
    id: cred.id,
    aadeUserId: cfg.aadeUserId,
    environment: cfg.environment,
    isActive: cred.isActive,
    lastValidatedAt: cred.lastValidatedAt,
  };
}

/** Everyone in the organisation may see the sync status; it is read only. */
export async function getMyDataSyncStatus() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  return getSyncStatus(session.org.id);
}
