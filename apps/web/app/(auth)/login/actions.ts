"use server";

import { auth } from "@/lib/auth-server";
import { ensureDemoAccount, isDemoModeEnabled } from "@/lib/demo";
import { DEMO_USER } from "@/lib/demo/data-pool";
import { createLogger } from "@/lib/logging";

const logger = createLogger("demo");

// Returns demo sign-in credentials for the client to prefill and submit.
// Provisions the demo user, org, and dataset on first call. Unavailable when
// the flag is off, so credentials never leak in prod.
export async function getDemoCredentialsAction(): Promise<
  { email: string; password: string } | { unavailable: true }
> {
  if (!isDemoModeEnabled()) return { unavailable: true };
  try {
    await ensureDemoAccount(auth);
  } catch (error) {
    logger.error("demo.start-failed", { error });
    return { unavailable: true };
  }
  return { email: DEMO_USER.email, password: DEMO_USER.password };
}
