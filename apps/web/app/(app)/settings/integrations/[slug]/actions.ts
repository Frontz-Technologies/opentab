"use server";

import { revalidatePath } from "next/cache";
import { eq, and } from "drizzle-orm";
import {
  authorize,
  DEMO_LIMIT,
  FORBIDDEN,
  authorizeSession,
  isRefusedInDemo,
} from "@/lib/permissions";
import { db } from "@/lib/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { getCountryProvider } from "@/lib/country";
import type { Integration } from "@opentab/country-kit";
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
  const session = await authorizeSession("settings.manage");
  if (!session) return { success: false as const, error: FORBIDDEN };
  if (
    isRefusedInDemo(
      { demo: session.user.isDemo },
      "save_integration_credentials",
    )
  ) {
    return { success: false as const, error: DEMO_LIMIT };
  }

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
        eq(countryIntegrationCredentials.orgId, session.org.id),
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
          eq(countryIntegrationCredentials.orgId, session.org.id),
        ),
      );
    log.info("credentials updated", {
      orgId: session.org.id,
      countryCode,
      kind: integration.kind,
    });
  } else {
    await db.insert(countryIntegrationCredentials).values({
      orgId: session.org.id,
      countryCode,
      kind: integration.kind,
      configJson: encrypted,
      isActive: true,
    });
    log.info("credentials created", {
      orgId: session.org.id,
      countryCode,
      kind: integration.kind,
    });
  }

  // Lets an integration react to a save.
  await integration.onCredentialsSaved?.(session.org.id);

  revalidatePath(`/settings/integrations/${slug}`);
  return { success: true };
}

export async function testIntegrationConnection(slug: string) {
  const session = await authorizeSession("settings.manage");
  if (!session) return { success: false as const, error: FORBIDDEN };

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
        eq(countryIntegrationCredentials.orgId, session.org.id),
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
      orgId: session.org.id,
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
    orgId: session.org.id,
  });
  done("test-connection finished", {
    orgId: session.org.id,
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
          eq(countryIntegrationCredentials.orgId, session.org.id),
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
  const session = await authorizeSession("settings.manage");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const match = findIntegrationBySlug(session.org.countryCode, slug);
  if (!match) return { success: false, error: "Integration not found" };
  const { integration, countryCode } = match;

  await db
    .delete(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, session.org.id),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, integration.kind),
      ),
    );

  log.info("credentials deleted", {
    orgId: session.org.id,
    countryCode,
    kind: integration.kind,
  });

  await integration.onCredentialsRemoved?.(session.org.id);

  revalidatePath(`/settings/integrations/${slug}`);
  return { success: true };
}
