import { z } from "zod";
import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import type { Integration } from "@opentab/country-kit";
import {
  decryptConfig,
  encryptConfig,
  getCountryProvider,
  throttleTestConnection,
} from "@/lib/country";
import {
  integrationSlugSchema,
  saveIntegrationCredentialsSchema,
} from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, issuesFromZod } from "../core/errors";
import type { HandlerContext } from "../core/context";

const log = createLogger("country-integration-credentials");

const integrationEntity = defineEntity({
  name: "integration_credentials",
  title: "Integration credentials",
  description:
    "The stored login for one country integration, named by its slug.",
  singleton: true,
});

const OK = z.object({ ok: z.literal(true) });
const DELETED = z.object({ deleted: z.literal(true) });

/** Credentials are never offered to the agent or MCP, whatever the risk. */
const WEB = ["web"] as const;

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

function integrationFor(ctx: HandlerContext, slug: string) {
  const match = findIntegrationBySlug(ctx.org.countryCode, slug);
  if (!match) throw new CapabilityError("not_found", "Integration not found");
  return match;
}

const credentialWhere = (orgId: string, countryCode: string, kind: string) =>
  and(
    eq(countryIntegrationCredentials.orgId, orgId),
    eq(countryIntegrationCredentials.countryCode, countryCode),
    eq(countryIntegrationCredentials.kind, kind),
  );

async function findCredential(
  db: Db,
  orgId: string,
  countryCode: string,
  kind: string,
) {
  const [row] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(credentialWhere(orgId, countryCode, kind));
  return row;
}

/** Inserts the credential, or replaces the stored one and turns it on. */
async function storeCredential(
  db: Db,
  at: { orgId: string; countryCode: string; kind: string },
  configJson: Record<string, unknown>,
  { forgetValidation }: { forgetValidation: boolean },
) {
  const existing = await findCredential(db, at.orgId, at.countryCode, at.kind);
  if (existing) {
    // Pair the id check with orgId in the WHERE clause so the mutation stays
    // org-scoped even if a future caller refactor drops the scoped SELECT.
    await db
      .update(countryIntegrationCredentials)
      .set({
        configJson,
        isActive: true,
        ...(forgetValidation ? { lastValidatedAt: null } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(countryIntegrationCredentials.id, existing.id),
          eq(countryIntegrationCredentials.orgId, at.orgId),
        ),
      );
  } else {
    await db
      .insert(countryIntegrationCredentials)
      .values({ ...at, configJson, isActive: true });
  }
  log.info(existing ? "credentials updated" : "credentials created", {
    orgId: at.orgId,
    countryCode: at.countryCode,
    kind: at.kind,
  });
  return existing;
}

/** The text of a failed check, without any stored secret a service echoed. */
function withoutSecrets(text: string, secrets: string[]): string {
  return secrets.reduce(
    (out, secret) => (secret ? out.split(secret).join("***") : out),
    text,
  );
}

/**
 * Checks the stored login against the service. The outside call has no
 * transaction open (`db: "none"`): each piece of database work is its own
 * short scope.
 */
async function testStoredCredential(
  ctx: HandlerContext,
  integration: Integration,
  countryCode: string,
  toConfig: (stored: Record<string, unknown>) => Record<string, unknown>,
  secretsOf: (config: Record<string, unknown>) => string[],
) {
  if (!integration.validateCredentials) return { ok: true as const };
  const orgId = ctx.principal.orgId;
  const kind = integration.kind;
  const cred = await ctx.inOrg((db) =>
    findCredential(db, orgId, countryCode, kind),
  );
  if (!cred) throw new CapabilityError("not_found", "No credentials found");

  const throttled = throttleTestConnection(cred.lastValidatedAt);
  if (throttled) throw new CapabilityError("unavailable", throttled);

  let config: Record<string, unknown>;
  try {
    config = toConfig(cred.configJson as Record<string, unknown>);
  } catch (error) {
    log.error("test-connection: decrypt failed", {
      orgId,
      countryCode,
      kind,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw new CapabilityError(
      "invalid_state",
      "Unable to decrypt credentials. Contact support.",
    );
  }

  const done = log.time("test-connection");
  const result = await integration.validateCredentials(config, { orgId });
  done("test-connection finished", {
    orgId,
    countryCode,
    kind,
    ok: result.ok,
  });
  if (!result.ok) {
    throw new CapabilityError(
      "external_failed",
      withoutSecrets(
        result.errors?.join("; ") ?? "Validation failed",
        secretsOf(config),
      ),
    );
  }

  const now = ctx.now();
  await ctx.inOrg((db) =>
    db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: now, updatedAt: now })
      .where(
        and(
          eq(countryIntegrationCredentials.id, cred.id),
          eq(countryIntegrationCredentials.orgId, orgId),
        ),
      ),
  );
  return { ok: true as const };
}

const saveIntegration = defineCapability({
  name: "save_integration_credentials",
  secretInput: true,
  entity: "integration_credentials",
  operation: "update",
  effect: "write",
  title: "Save integration credentials",
  description: "Stores the login for a country integration, encrypted.",
  input: saveIntegrationCredentialsSchema,
  output: OK,
  risk: "R3",
  permission: "settings.manage",
  surfaces: WEB,
  revalidate: (input) => [`/settings/integrations/${input.slug}`],
  handler: async (ctx, { slug, values }) => {
    const { integration, countryCode } = integrationFor(ctx, slug);
    if (!integration.configSchema) {
      throw new CapabilityError(
        "invalid_state",
        "Integration does not declare a configSchema",
      );
    }
    const parsed = integration.configSchema.safeParse(values);
    if (!parsed.success) {
      throw new CapabilityError(
        "invalid_input",
        "The credentials are not valid.",
        {
          issues: issuesFromZod(parsed.error),
        },
      );
    }
    const orgId = ctx.principal.orgId;
    await storeCredential(
      ctx.db,
      { orgId, countryCode, kind: integration.kind },
      encryptConfig(
        parsed.data as Record<string, unknown>,
        integration.publicFields ?? [],
      ),
      { forgetValidation: true },
    );
    // Lets an integration react to a save.
    ctx.afterCommit(() => integration.onCredentialsSaved?.(orgId));
    return { ok: true as const };
  },
});

const testIntegration = defineCapability({
  name: "test_integration_connection",
  entity: "integration_credentials",
  operation: "act",
  action: "test_connection",
  target: "entity",
  effect: "read",
  title: "Test integration connection",
  description: "Checks the stored login with the integration's service.",
  input: integrationSlugSchema,
  output: OK,
  risk: "R0",
  permission: "settings.manage",
  surfaces: WEB,
  db: "none",
  handler: (ctx, { slug }) => {
    const { integration, countryCode } = integrationFor(ctx, slug);
    const publicFields = integration.publicFields ?? [];
    return testStoredCredential(
      ctx,
      integration,
      countryCode,
      (stored) => decryptConfig(stored, publicFields),
      (config) =>
        Object.entries(config).flatMap(([key, value]) =>
          !publicFields.includes(key) && typeof value === "string"
            ? [value]
            : [],
        ),
    );
  },
});

const deleteIntegration = defineCapability({
  name: "delete_integration_credentials",
  entity: "integration_credentials",
  operation: "delete",
  effect: "write",
  title: "Delete integration credentials",
  description: "Deletes the stored login for a country integration.",
  input: integrationSlugSchema,
  output: DELETED,
  risk: "R3",
  permission: "settings.manage",
  surfaces: WEB,
  revalidate: (input) => [`/settings/integrations/${input.slug}`],
  handler: async (ctx, { slug }) => {
    const { integration, countryCode } = integrationFor(ctx, slug);
    const orgId = ctx.principal.orgId;
    await ctx.db
      .delete(countryIntegrationCredentials)
      .where(credentialWhere(orgId, countryCode, integration.kind));
    log.info("credentials deleted", {
      orgId,
      countryCode,
      kind: integration.kind,
    });
    ctx.afterCommit(() => integration.onCredentialsRemoved?.(orgId));
    return { deleted: true as const };
  },
});

export const taxCredentialsArea = {
  entities: [integrationEntity],
  capabilities: [saveIntegration, testIntegration, deleteIntegration],
};
