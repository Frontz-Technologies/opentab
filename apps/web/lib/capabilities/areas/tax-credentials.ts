import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { credentialCheckCode, type Integration } from "@opentab/country-kit";
import {
  MydataIntegration,
  decryptConfig,
  enabledIntegrations,
  encryptConfig,
  encryptMydataKey,
  getCountryProvider,
  isValidStartDate,
  onMydataCredentialsRemoved,
  onMydataCredentialsSaved,
  setStartDate,
  testConnectionWaitSeconds,
} from "@/lib/country";
import {
  integrationSlugSchema,
  saveIntegrationCredentialsSchema,
  saveMyDataCredentialsSchema,
} from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, issuesFromZod, reasonError } from "../core/errors";
import type { HandlerContext } from "../core/context";

const log = createLogger("country-integration-credentials");

const integrationEntity = defineEntity({
  name: "integration_credentials",
  title: "Integration credentials",
  description:
    "The stored login for one country integration, named by its slug.",
  singleton: true,
});

const mydataEntity = defineEntity({
  name: "mydata_credentials",
  title: "myDATA credentials",
  description: "The organisation's stored login for the myDATA service.",
  singleton: true,
});

const GR = "GR";
const MYDATA = "mydata";
const MYDATA_PAGE = "/settings/integrations/mydata";
const OK = z.object({ ok: z.literal(true) });
const DELETED = z.object({ deleted: z.literal(true) });

/** Credentials are never offered to the agent or MCP, whatever the risk. */
const WEB = ["web"] as const;

function findIntegrationBySlug(
  countryCode: string,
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
) {
  if (!integration.validateCredentials) return { ok: true as const };
  const orgId = ctx.principal.orgId;
  const kind = integration.kind;
  const cred = await ctx.inOrg((db) =>
    findCredential(db, orgId, countryCode, kind),
  );
  if (!cred) throw new CapabilityError("not_found", "No credentials found");

  const wait = testConnectionWaitSeconds(cred.lastValidatedAt);
  if (wait !== null) {
    throw new CapabilityError("unavailable", "Tested a moment ago.", {
      issues: [
        { path: "reason", message: "too_soon" },
        { path: "wait", message: String(wait) },
      ],
    });
  }

  let config: Record<string, unknown>;
  try {
    config = toConfig(cred.configJson as Record<string, unknown>);
  } catch (error) {
    log.error("test-connection: decrypt failed", {
      orgId,
      countryCode,
      kind,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    throw reasonError(
      "invalid_state",
      "The stored login cannot be read.",
      "decrypt_failed",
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
    // The service's own text is never passed on: it may echo the login.
    log.warn("test-connection: refused", { orgId, countryCode, kind });
    throw reasonError(
      "external_failed",
      "The service did not accept the login.",
      credentialCheckCode(result.errors) ?? "check_failed",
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
          sql`${countryIntegrationCredentials.configJson} = ${JSON.stringify(cred.configJson)}::jsonb`,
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
    // Lets an integration react to a save. Optional: the worker's reconcile
    // makes the schedulers match the saved logins.
    ctx.afterCommit(() => integration.onCredentialsSaved?.(orgId), {
      optional: true,
    });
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
    return testStoredCredential(ctx, integration, countryCode, (stored) =>
      decryptConfig(stored, publicFields),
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
    ctx.afterCommit(() => integration.onCredentialsRemoved?.(orgId), {
      optional: true,
    });
    return { deleted: true as const };
  },
});

const saveMyData = defineCapability({
  name: "save_mydata_credentials",
  secretInput: true,
  entity: "mydata_credentials",
  operation: "update",
  effect: "write",
  title: "Save myDATA credentials",
  description: "Stores the myDATA login, encrypted, and starts the sync.",
  input: saveMyDataCredentialsSchema,
  output: OK,
  risk: "R3",
  permission: "settings.manage",
  surfaces: WEB,
  revalidate: () => [MYDATA_PAGE],
  handler: async (ctx, input) => {
    const orgId = ctx.principal.orgId;
    const { aadeUserId, subscriptionKey, environment, startDate } = input;
    if (
      startDate &&
      !isValidStartDate(startDate, ctx.now().toISOString().slice(0, 10))
    ) {
      throw reasonError(
        "invalid_input",
        "The start date is not valid.",
        "start_date_invalid",
      );
    }
    const existing = await storeCredential(
      ctx.db,
      { orgId, countryCode: GR, kind: MYDATA },
      {
        aadeUserId,
        subscriptionKey: encryptMydataKey(subscriptionKey),
        environment,
      },
      { forgetValidation: false },
    );
    // The first run, or a reconnect, uses the chosen date: written before scheduling.
    const chosenDate =
      (!existing || !existing.isActive) && startDate ? startDate : null;
    // Optional: the login is saved, and the reconcile schedules the sync.
    ctx.afterCommit(
      async () => {
        if (chosenDate) {
          await setStartDate(orgId, chosenDate).catch((err) =>
            log.warn("could not set the start date", {
              orgId,
              errorMessage: err instanceof Error ? err.message : String(err),
            }),
          );
        }
        // Never throws: Redis down must not fail the save.
        await onMydataCredentialsSaved(orgId);
      },
      { optional: true },
    );
    return { ok: true as const };
  },
});

const testMyData = defineCapability({
  name: "test_mydata_connection",
  entity: "mydata_credentials",
  operation: "act",
  action: "test_connection",
  target: "entity",
  effect: "read",
  title: "Test myDATA connection",
  description: "Checks the stored myDATA login with the service.",
  input: z.object({}).strict(),
  output: OK,
  risk: "R0",
  permission: "settings.manage",
  surfaces: WEB,
  db: "none",
  // The service decrypts the stored login itself.
  handler: (ctx) =>
    testStoredCredential(ctx, MydataIntegration, GR, (stored) => stored),
});

const deleteMyData = defineCapability({
  name: "delete_mydata_credentials",
  entity: "mydata_credentials",
  operation: "delete",
  effect: "write",
  title: "Delete myDATA credentials",
  description: "Deletes the stored myDATA login and stops the sync.",
  input: z.object({}).strict(),
  output: DELETED,
  risk: "R3",
  permission: "settings.manage",
  surfaces: WEB,
  revalidate: () => [MYDATA_PAGE],
  handler: async (ctx) => {
    const orgId = ctx.principal.orgId;
    await ctx.db
      .delete(countryIntegrationCredentials)
      .where(credentialWhere(orgId, GR, MYDATA));
    log.info("credentials deleted", { orgId, kind: MYDATA });
    ctx.afterCommit(() => onMydataCredentialsRemoved(orgId), {
      optional: true,
    });
    return { deleted: true as const };
  },
});

const getMyDataStatus = defineCapability({
  name: "get_mydata_credentials_status",
  entity: "mydata_credentials",
  operation: "get",
  effect: "read",
  title: "Get myDATA credentials status",
  description: "Shows whether a myDATA login is stored. Never the login.",
  input: z.object({}).strict(),
  output: z
    .object({
      id: z.uuid(),
      enabled: z.boolean(),
      aadeUserId: z.string(),
      environment: z.string(),
      isActive: z.boolean(),
      lastValidatedAt: z.string().nullable(),
    })
    .nullable(),
  risk: "R0",
  permission: "books.read",
  surfaces: WEB,
  handler: async (ctx) => {
    const orgId = ctx.principal.orgId;
    const cred = await findCredential(ctx.db, orgId, GR, MYDATA);
    if (!cred) return null;
    const cfg = cred.configJson as { aadeUserId: string; environment: string };
    const enabled = (
      await enabledIntegrations(ctx.db, {
        id: orgId,
        countryCode: ctx.org.countryCode,
      })
    ).some((i) => i.kind === MYDATA);
    return {
      id: cred.id,
      enabled,
      aadeUserId: cfg.aadeUserId,
      environment: cfg.environment,
      isActive: cred.isActive,
      lastValidatedAt: cred.lastValidatedAt?.toISOString() ?? null,
    };
  },
});

export const taxCredentialsArea = {
  entities: [integrationEntity, mydataEntity],
  capabilities: [
    saveIntegration,
    testIntegration,
    deleteIntegration,
    saveMyData,
    testMyData,
    deleteMyData,
    getMyDataStatus,
  ],
};
