import { eq } from "drizzle-orm";
import { z } from "zod";
import { organisations } from "@opentab/db/schema";
import {
  buildShareEmail,
  buildShareLink,
  createBuildingPackage,
  createShare,
  getShareBaseUrl,
  isFuturePeriod,
  isPrivateHost,
  listShareEvents,
  newShareSecrets,
  periodSchema,
  releaseEmailSlot,
  reserveEmailSlot,
  revokeShare,
  shareMatchesToken,
  type ShareLocale,
} from "@/lib/accountant-package";
import {
  accountantPackageIdSchema,
  createAccountantShareSchema,
  emailAccountantShareSchema,
} from "@/lib/entities";
import { isEmailConfigured, sendEmail } from "@/lib/email";
import { enqueue, enqueueInTx, QUEUE } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, reasonError } from "../core/errors";
import { todayFor } from "../core/context";

const log = createLogger("accountant-share-actions");

const packageEntity = defineEntity({
  name: "accountant_package",
  title: "Accountant package",
  description: "A ZIP of one month's documents, built for an accountant.",
  singleton: false,
});

const shareEntity = defineEntity({
  name: "accountant_share",
  title: "Accountant share link",
  description:
    "The link and password that let an accountant download one package.",
  singleton: false,
});

const PAGE = ["/accountant"];

const startBuild = defineCapability({
  name: "start_accountant_package_build",
  entity: "accountant_package",
  operation: "create",
  effect: "write",
  title: "Start an accountant package build",
  description:
    "Starts the ZIP of one month (YYYY-MM). A build already running for the month is returned instead.",
  input: z.object({ period: periodSchema }),
  output: z.object({ id: z.uuid(), created: z.boolean() }),
  risk: "R1",
  permission: "books.export",
  surfaces: ["web"],
  revalidate: () => PAGE,
  handler: async (ctx, { period }) => {
    if (isFuturePeriod(period, todayFor(ctx))) {
      throw reasonError(
        "invalid_input",
        "The month has not started yet.",
        "future_period",
      );
    }
    const orgId = ctx.principal.orgId;
    const pkg = await createBuildingPackage(
      orgId,
      ctx.principal.userId,
      period,
      ctx.db,
    );
    if (!pkg.created) return { id: pkg.id, created: false };

    // The job row is saved with the package, so a lost queue loses no build.
    // The same job id is also tried at once after the commit: the worker then
    // starts now, not at the next outbox pass.
    const payload = { orgId, packageId: pkg.id };
    const jobId = await enqueueInTx(
      ctx.db,
      orgId,
      QUEUE.BUILD_ACCOUNTANT_PACKAGE,
      payload,
    );
    ctx.afterCommit(async () => {
      try {
        await enqueue(QUEUE.BUILD_ACCOUNTANT_PACKAGE, payload, { jobId });
      } catch (err) {
        log.warn("package build waits for the outbox", {
          orgId,
          packageId: pkg.id,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    });
    return { id: pkg.id, created: true };
  },
});

const createShareLink = defineCapability({
  name: "create_accountant_share_link",
  secretOutput: true,
  entity: "accountant_share",
  operation: "create",
  effect: "write",
  title: "Create a share link",
  description:
    "Creates or replaces the share link of a ready package. The old link stops working. The token and password are in the answer and shown once.",
  input: createAccountantShareSchema,
  output: z.object({
    id: z.uuid(),
    /** Null when no app URL is configured: the link can not be built. */
    link: z.string().nullable(),
    token: z.string(),
    password: z.string(),
    expiresAt: z.iso.datetime(),
    emailAvailable: z.boolean(),
    privateHost: z.boolean(),
  }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => PAGE,
  // The slow password hash runs before the transaction opens.
  prepare: () => newShareSecrets(),
  handler: async (ctx, input, secrets) => {
    const share = await createShare(
      {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        ...input,
      },
      ctx.db,
      secrets,
    );
    if (!share) throw new CapabilityError("not_found", "Package not found");
    const base = getShareBaseUrl();
    return {
      id: input.packageId,
      link: buildShareLink(share.token),
      token: share.token,
      password: share.password,
      expiresAt: share.expiresAt.toISOString(),
      emailAvailable: base !== null && isEmailConfigured(),
      privateHost: base !== null && isPrivateHost(base),
    };
  },
});

const revokeShareLink = defineCapability({
  name: "revoke_accountant_share_link",
  entity: "accountant_share",
  operation: "delete",
  effect: "write",
  title: "Revoke a share link",
  description: "Stops the share link of a package at once.",
  input: z.object({ id: accountantPackageIdSchema }),
  output: z.object({ revoked: z.literal(true) }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => PAGE,
  handler: async (ctx, { id }) => {
    const revoked = await revokeShare(
      {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        packageId: id,
      },
      ctx.db,
    );
    if (!revoked) throw new CapabilityError("not_found", "No live link");
    return { revoked: true as const };
  },
});

const emailShareLink = defineCapability({
  name: "email_accountant_share_link",
  secretInput: true,
  entity: "accountant_share",
  operation: "act",
  action: "email_link",
  target: "record",
  effect: "write",
  title: "Email a share link",
  description:
    "Mails the current link (never the password) of a package to one address. The token must be the package's current link.",
  input: emailAccountantShareSchema
    .omit({ packageId: true })
    .extend({ id: accountantPackageIdSchema }),
  output: z.object({ sent: z.literal(true) }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  handler: async (ctx, { id, token, recipient }) => {
    const orgId = ctx.principal.orgId;
    const link = buildShareLink(token);
    if (!link || !isEmailConfigured()) {
      throw reasonError(
        "unavailable",
        "Email is not set up on this server.",
        "emailUnavailable",
      );
    }
    const share = await shareMatchesToken(
      { orgId, packageId: id, token },
      ctx.db,
    );
    if (!share) throw new CapabilityError("not_found", "No live link");

    const slot = await reserveEmailSlot(
      { orgId, userId: ctx.principal.userId, packageId: id, recipient },
      ctx.db,
    );
    if (!slot.ok) {
      throw reasonError(
        "unavailable",
        "The email limit is reached.",
        slot.reason,
      );
    }
    const [org] = await ctx.db
      .select({ name: organisations.name })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const locale = ["en", "el", "es"].includes(ctx.org.locale)
      ? (ctx.org.locale as ShareLocale)
      : "en";

    ctx.afterCommit(async ({ inOrg }) => {
      try {
        const mail = await buildShareEmail({
          company: org?.name ?? "",
          period: share.period,
          link,
          expiresAt: share.expiresAt,
          locale,
        });
        await sendEmail({ to: recipient, ...mail });
      } catch (err) {
        log.error("share email failed", {
          packageId: id,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        // The slot goes back; a failure here must not hide the send failure.
        await inOrg((db) => releaseEmailSlot(orgId, slot.id, db)).catch(
          (releaseErr) =>
            log.error("share email slot not released", {
              packageId: id,
              errorMessage:
                releaseErr instanceof Error
                  ? releaseErr.message
                  : String(releaseErr),
            }),
        );
        throw reasonError(
          "external_failed",
          "The email could not be sent. The link still works.",
          "sendFailed",
        );
      }
    });
    return { sent: true as const };
  },
});

const getShareActivity = defineCapability({
  name: "get_accountant_share_activity",
  entity: "accountant_share",
  operation: "get",
  effect: "read",
  title: "Share link activity",
  description: "The newest share events of one package, newest first.",
  input: z.object({ id: accountantPackageIdSchema }),
  output: z.object({
    events: z.array(
      z.object({ id: z.string(), type: z.string(), at: z.iso.datetime() }),
    ),
  }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  handler: async (ctx, { id }) => {
    const rows = await listShareEvents(ctx.principal.orgId, id, 30, ctx.db);
    return {
      events: rows.map((r) => ({
        id: r.id,
        type: r.type,
        at: r.createdAt.toISOString(),
      })),
    };
  },
});

export const accountantPackageArea = {
  entities: [packageEntity, shareEntity],
  capabilities: [
    startBuild,
    createShareLink,
    revokeShareLink,
    emailShareLink,
    getShareActivity,
  ],
};
