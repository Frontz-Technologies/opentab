"use server";

import { runAction } from "@/lib/capabilities";

/** Creates or replaces the link of a ready package; the password is shown once. */
export async function createShareLink(input: unknown) {
  return runAction("create_accountant_share_link", input);
}

/** Stops the link at once. */
export async function revokeShareLink(packageId: string) {
  return runAction("revoke_accountant_share_link", { id: packageId });
}

/** Mails the link (never the password); token must be the current link. */
export async function emailShareLink(input: {
  packageId: string;
  token: string;
  recipient: string;
  confirmed: boolean;
}) {
  const { packageId, ...rest } = input ?? {};
  return runAction("email_accountant_share_link", { id: packageId, ...rest });
}

export async function getShareActivity(packageId: string) {
  return runAction("get_accountant_share_activity", { id: packageId });
}
