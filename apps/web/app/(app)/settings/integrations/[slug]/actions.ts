"use server";

import { revalidatePath } from "next/cache";
import { eq, and } from "drizzle-orm";
import { getSession } from "@/lib/session";
import { authorize, ForbiddenError } from "@/lib/permissions";
import { db } from "@/lib/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { getCountryProvider } from "@/lib/country";
import type { Integration } from "@/lib/country/types";
import { encryptConfig, decryptConfig } from "@/lib/country/crypto";
import { createLogger } from "@/lib/logging";
import { throttleTestConnection } from "@/lib/country/test-connection-throttle";

const log = createLogger("country-integration-credentials");

function findIntegrationBySlug(
  countryCode: string | null,
  slug: string,
): { integration: Integration; countryCode: string } | null {
  const provider = getCountryProvider(countryCode);
  const integration = provider.integrations.find(
    (i) => i.settingsPage?.slug === slug || i.kind === slug,
  );
  // Integrations with their own settings page are not served by the generic form.
  if (!integration || integration.settingsPage) return null;
  return { integration, countryCode: provider.code };
}

function formDataToObject(formData: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of formData.entries()) {
    out[k] = typeof v === "string" ? v : v;
  }
  return out;
}

export async function saveIntegrationCredentials(
  slug: string,
  formData: FormData,
) {
  const principal = await authorize("settings.manage");
  if (!principal) throw new ForbiddenError();
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const match = findIntegrationBySlug(session.org.countryCode, slug);
  if (!match) {
    return { success: false, error: "Integration not found" };
  }
  const { integration, countryCode } = match;

  if (!integration.configSchema) {
    return {
      success: false,
      error: "Integration does not declare a configSchema",
    };
  }

  const raw = formDataToObject(formData);
  const parsed = integration.configSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.flatten().fieldErrors,
    };
  }

  const encrypted = encryptConfig(
    parsed.data as Record<string, unknown>,
    integration.publicFields ?? [],
  );

  const [existing] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, principal.orgId),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, integration.kind),
      ),
    );

  if (existing) {
    // Pair the id check with orgId in the WHERE clause so the mutation stays
    // org-scoped even if a future caller refactor drops the scoped SELECT.
    await db
      .update(countryIntegrationCredentials)
      .set({
        configJson: encrypted,
        isActive: true,
        lastValidatedAt: null,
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
      countryCode,
      kind: integration.kind,
    });
  } else {
    await db.insert(countryIntegrationCredentials).values({
      orgId: principal.orgId,
      countryCode,
      kind: integration.kind,
      configJson: encrypted,
      isActive: true,
    });
    log.info("credentials created", {
      orgId: principal.orgId,
      countryCode,
      kind: integration.kind,
    });
  }

  // Lets an integration react to a save.
  await integration.onCredentialsSaved?.(principal.orgId);

  revalidatePath(`/settings/integrations/${slug}`);
  return { success: true };
}

export async function testIntegrationConnection(slug: string) {
  const principal = await authorize("settings.manage");
  if (!principal) throw new ForbiddenError();
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const match = findIntegrationBySlug(session.org.countryCode, slug);
  if (!match) return { success: false, error: "Integration not found" };
  const { integration, countryCode } = match;

  if (!integration.validateCredentials) {
    return { success: true };
  }

  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, principal.orgId),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, integration.kind),
      ),
    );

  if (!cred) return { success: false, error: "No credentials found" };

  const throttleError = throttleTestConnection(cred.lastValidatedAt);
  if (throttleError) return { success: false, error: throttleError };

  let decrypted;
  try {
    decrypted = decryptConfig(
      cred.configJson as Record<string, unknown>,
      integration.publicFields ?? [],
    );
  } catch (error) {
    log.error("test-connection: decrypt failed", {
      orgId: principal.orgId,
      countryCode,
      kind: integration.kind,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return {
      success: false,
      error: "Unable to decrypt credentials. Contact support.",
    };
  }

  const done = log.time("test-connection");
  const result = await integration.validateCredentials(decrypted, {
    orgId: principal.orgId,
  });
  done("test-connection finished", {
    orgId: principal.orgId,
    countryCode,
    kind: integration.kind,
    ok: result.ok,
  });

  if (result.ok) {
    // Defence-in-depth: scope the lastValidatedAt update by orgId.
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(countryIntegrationCredentials.id, cred.id),
          eq(countryIntegrationCredentials.orgId, principal.orgId),
        ),
      );
    return { success: true };
  }

  return {
    success: false,
    error: result.errors?.join("; ") ?? "Validation failed",
  };
}

export async function deleteIntegrationCredentials(slug: string) {
  const principal = await authorize("settings.manage");
  if (!principal) throw new ForbiddenError();
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const match = findIntegrationBySlug(session.org.countryCode, slug);
  if (!match) return { success: false, error: "Integration not found" };
  const { integration, countryCode } = match;

  await db
    .delete(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, principal.orgId),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, integration.kind),
      ),
    );

  log.info("credentials deleted", {
    orgId: principal.orgId,
    countryCode,
    kind: integration.kind,
  });

  await integration.onCredentialsRemoved?.(principal.orgId);

  revalidatePath(`/settings/integrations/${slug}`);
  return { success: true };
}
