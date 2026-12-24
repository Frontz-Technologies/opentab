"use server";

import { runAction } from "@/lib/capabilities";

/**
 * Creates or replaces the share link of a ready package. The old link, if
 * any, stops working. The password is returned here and shown once.
 */
export async function createShareLink(input: unknown) {
  return runAction("create_accountant_share_link", input);
}

/** Stops the link at once. */
export async function revokeShareLink(packageId: string) {
  return runAction("revoke_accountant_share_link", { id: packageId });
}

/**
 * Mails the link (never the password) to one address. token must be this
 * package's current link; confirmed must be true.
 */
export async function emailShareLink(input: {
  packageId: string;
  token: string;
  recipient: string;
  confirmed: boolean;
}) {
  const { packageId, ...rest } = input ?? {};
  return runAction("email_accountant_share_link", { id: packageId, ...rest });
}

/** The share audit list of one package, newest first. */
export async function getShareActivity(packageId: string) {
  return runAction("get_accountant_share_activity", { id: packageId });
}
