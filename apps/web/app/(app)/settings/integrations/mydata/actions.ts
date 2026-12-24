"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import {
  authorize,
  DEMO_LIMIT,
  FORBIDDEN,
  isRefusedInDemo,
} from "@/lib/permissions";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { enabledIntegrations } from "@/lib/country";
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
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };
  if (isRefusedInDemo(principal, "save_mydata_credentials")) {
    return { success: false as const, error: DEMO_LIMIT };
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
    .where(grMydataFilter(principal.orgId));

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
        // Saving reconnects: an inactive credential becomes active again.
        isActive: true,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(countryIntegrationCredentials.id, existing.id),
          eq(countryIntegrationCredentials.orgId, principal.orgId),
        ),
      );
    log.info("credentials updated", {
      orgId: principal.orgId,
      kind: MYDATA,
      environment,
    });
  } else {
    await db.insert(countryIntegrationCredentials).values({
      orgId: principal.orgId,
      countryCode: GR,
      kind: MYDATA,
      configJson,
    });
    log.info("credentials created", {
      orgId: principal.orgId,
      kind: MYDATA,
      environment,
    });
  }

  // The first run, or a reconnect, uses the chosen date: written before scheduling.
  if ((!existing || !existing.isActive) && startDate) {
    await setStartDate(principal.orgId, startDate).catch((err) =>
      log.warn("could not set the start date", {
        orgId: principal.orgId,
        errorMessage: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // Never throws: Redis down must not fail the save.
  await onMydataCredentialsSaved(principal.orgId);

  revalidatePath(MYDATA_SETTINGS_PATH);
  return { success: true };
}

export async function testMyDataConnection() {
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(grMydataFilter(principal.orgId));

  if (!cred) {
    log.warn("test-connection: no credentials found", {
      orgId: principal.orgId,
      kind: MYDATA,
    });
    return { success: false, error: "No credentials found" };
  }

  const throttleError = throttleTestConnection(cred.lastValidatedAt);
  if (throttleError) return { success: false, error: throttleError };

  const done = log.time("test-connection");
  const result = await MydataIntegration.validateCredentials!(
    cred.configJson as Record<string, unknown>,
    { orgId: principal.orgId },
  );
  done("test-connection finished", {
    orgId: principal.orgId,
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
          eq(countryIntegrationCredentials.orgId, principal.orgId),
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
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  await db
    .delete(countryIntegrationCredentials)
    .where(grMydataFilter(principal.orgId));

  log.info("credentials deleted", { orgId: principal.orgId, kind: MYDATA });

  await onMydataCredentialsRemoved(principal.orgId);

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
  const enabled = (await enabledIntegrations(db, session.org)).some(
    (i) => i.kind === MYDATA,
  );

  return {
    id: cred.id,
    enabled,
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
