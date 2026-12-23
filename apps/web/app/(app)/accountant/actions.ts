"use server";

import { revalidatePath } from "next/cache";
import { authorize, authorizeSession } from "@/lib/permissions";
import {
  createBuildingPackage,
  isFuturePeriod,
  markPackageFailed,
  periodSchema,
} from "@/lib/accountant-package";
import { getToolContext } from "@/lib/tool-catalogue";
import { todayInZone } from "@/lib/reports";
import { createLogger } from "@/lib/logging";

const log = createLogger("accountant-actions");

export type StartBuildResult =
  | { success: true; packageId: string }
  | {
      success: false;
      error: "forbidden" | "invalidPeriod" | "futurePeriod" | "enqueueFailed";
    };

/**
 * Starts a package build for a month. A second call while a build is
 * running returns that build instead of starting another.
 */
export async function startBuild(period: string): Promise<StartBuildResult> {
  const session = await authorizeSession("books.export");
  if (!session) return { success: false, error: "forbidden" };

  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) return { success: false, error: "invalidPeriod" };
  const ctx = await getToolContext(session);
  if (isFuturePeriod(parsed.data, todayInZone(ctx.now(), ctx.org.timeZone))) {
    return { success: false, error: "futurePeriod" };
  }

  const orgId = session.org.id;
  const pkg = await createBuildingPackage(orgId, session.user.id, parsed.data);
  if (!pkg.created) return { success: true, packageId: pkg.id };

  try {
    const { enqueue, QUEUE } = await import("@/lib/jobs");
    // Package id is the job id, so a duplicate enqueue collapses into one
    // build. The build job's `building` check blocks a second build of the same
    // period.
    await enqueue(
      QUEUE.BUILD_ACCOUNTANT_PACKAGE,
      { orgId, packageId: pkg.id },
      { jobId: pkg.id },
    );
  } catch (err) {
    log.error("could not enqueue package build", {
      orgId,
      packageId: pkg.id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    await markPackageFailed(orgId, pkg.id);
    return { success: false, error: "enqueueFailed" };
  }

  revalidatePath("/accountant");
  return { success: true, packageId: pkg.id };
}
