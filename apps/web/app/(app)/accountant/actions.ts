"use server";

import { runAction } from "@/lib/web-context";

/**
 * Starts a package build for a month. A second call while a build is
 * running returns that build instead of starting another.
 */
export async function startBuild(period: string) {
  return runAction("start_accountant_package_build", { period });
}
