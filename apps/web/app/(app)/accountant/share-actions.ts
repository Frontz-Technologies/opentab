"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  authorize,
  authorizeSession,
  DEMO_LIMIT,
  isRefusedInDemo,
} from "@/lib/permissions";
import {
  buildShareEmail,
  buildShareLink,
  createShare,
  getShareBaseUrl,
  isPrivateHost,
  listShareEvents,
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
import { createLogger } from "@/lib/logging";

const log = createLogger("accountant-share-actions");

type ShareActionError =
  | "forbidden"
  | "invalid"
  | "notFound"
  | "failed"
  | "emailUnavailable"
  | "packageLimit"
  | "orgLimit"
  | "sendFailed"
  | typeof DEMO_LIMIT;

/** Only owners and admins may share, regenerate, email or revoke a link. */
async function getSharer() {
  return authorizeSession("settings.manage");
}

export type CreateShareResult =
  | {
      success: true;
      /** Null when no app URL is configured: the link can not be built. */
      link: string | null;
      token: string;
      password: string;
      expiresAt: string;
      emailAvailable: boolean;
      privateHost: boolean;
    }
  | { success: false; error: ShareActionError };

/**
 * Creates or replaces the share link of a ready package. The old link, if
 * any, stops working. The password is returned here and shown once.
 */
export async function createShareLink(
  input: z.input<typeof createAccountantShareSchema>,
): Promise<CreateShareResult> {
  const session = await getSharer();
  if (!session) return { success: false, error: "forbidden" };
  if (isRefusedInDemo({ demo: session.user.isDemo }, "create_share_link")) {
    return { success: false, error: DEMO_LIMIT };
  }
  const parsed = createAccountantShareSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "invalid" };

  try {
    const share = await createShare({
      orgId: session.org.id,
      userId: session.user.id,
      ...parsed.data,
    });
    if (!share) return { success: false, error: "notFound" };

    revalidatePath("/accountant");
    const base = getShareBaseUrl();
    return {
      success: true,
      link: buildShareLink(share.token),
      token: share.token,
      password: share.password,
      expiresAt: share.expiresAt.toISOString(),
      emailAvailable: base !== null && isEmailConfigured(),
      privateHost: base !== null && isPrivateHost(base),
    };
  } catch (err) {
    log.error("could not create share link", {
      packageId: parsed.data.packageId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { success: false, error: "failed" };
  }
}

export type SimpleShareResult =
  { success: true } | { success: false; error: ShareActionError };

/** Stops the link at once. */
export async function revokeShareLink(
  packageId: string,
): Promise<SimpleShareResult> {
  const session = await getSharer();
  if (!session) return { success: false, error: "forbidden" };
  const id = accountantPackageIdSchema.safeParse(packageId);
  if (!id.success) return { success: false, error: "invalid" };

  const revoked = await revokeShare({
    orgId: session.org.id,
    userId: session.user.id,
    packageId: id.data,
  });
  if (!revoked) return { success: false, error: "notFound" };
  revalidatePath("/accountant");
  return { success: true };
}

/**
 * Mails the link (never the password) to one address. token must be this
 * package's current link; confirmed must be true.
 */
export async function emailShareLink(
  input: z.input<typeof emailAccountantShareSchema>,
): Promise<SimpleShareResult> {
  const session = await getSharer();
  if (!session) return { success: false, error: "forbidden" };
  if (isRefusedInDemo({ demo: session.user.isDemo }, "email_share_link")) {
    return { success: false, error: DEMO_LIMIT };
  }
  const parsed = emailAccountantShareSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "invalid" };
  const { packageId, token, recipient } = parsed.data;

  const link = buildShareLink(token);
  if (!link || !isEmailConfigured()) {
    return { success: false, error: "emailUnavailable" };
  }
  const share = await shareMatchesToken({
    orgId: session.org.id,
    packageId,
    token,
  });
  if (!share) return { success: false, error: "notFound" };

  const slot = await reserveEmailSlot({
    orgId: session.org.id,
    userId: session.user.id,
    packageId,
    recipient,
  });
  if (!slot.ok) return { success: false, error: slot.reason };

  const locale = ["en", "el", "es"].includes(session.user.locale)
    ? (session.user.locale as ShareLocale)
    : "en";
  try {
    const mail = await buildShareEmail({
      company: session.org.name,
      period: share.period,
      link,
      expiresAt: share.expiresAt,
      locale,
    });
    await sendEmail({ to: recipient, ...mail });
  } catch (err) {
    await releaseEmailSlot(session.org.id, slot.id);
    log.error("share email failed", {
      packageId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { success: false, error: "sendFailed" };
  }
  return { success: true };
}

export type ShareActivityResult =
  | {
      success: true;
      events: Array<{ id: string; type: string; at: string }>;
    }
  | { success: false; error: ShareActionError };

/** The share audit list of one package, newest first. */
export async function getShareActivity(
  packageId: string,
): Promise<ShareActivityResult> {
  const session = await getSharer();
  if (!session) return { success: false, error: "forbidden" };
  const id = accountantPackageIdSchema.safeParse(packageId);
  if (!id.success) return { success: false, error: "invalid" };

  const rows = await listShareEvents(session.org.id, id.data);
  return {
    success: true,
    events: rows.map((r) => ({
      id: r.id,
      type: r.type,
      at: r.createdAt.toISOString(),
    })),
  };
}
