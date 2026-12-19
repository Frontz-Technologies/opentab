"use server";

import { ensureDemoAccount, isDemoModeEnabled } from "@/lib/demo/ensure";
import { DEMO_USER } from "@/lib/demo/data-pool";

// Returns demo sign-in credentials for the client to prefill and submit.
// Provisions the demo user, org, and dataset on first call. Errors when the
// flag is off so credentials never leak in prod.
export async function getDemoCredentialsAction(): Promise<
  { email: string; password: string } | { error: string }
> {
  if (!isDemoModeEnabled()) {
    return { error: "Demo mode is not enabled on this deployment." };
  }
  await ensureDemoAccount();
  return { email: DEMO_USER.email, password: DEMO_USER.password };
}
