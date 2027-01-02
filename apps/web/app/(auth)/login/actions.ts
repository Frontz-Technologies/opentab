"use server";

import { auth } from "@/lib/auth-server";
import { DEMO_USER, ensureDemoAccount, isDemoModeEnabled } from "@/lib/demo";
import { createLogger } from "@/lib/logging";

const logger = createLogger("demo");

// Unavailable when the flag is off, so demo credentials never leak.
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
