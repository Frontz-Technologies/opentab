"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import { authorize } from "@/lib/permissions";
import {
  createBuildingPackage,
  isFuturePeriod,
  markPackageFailed,
  periodSchema,
} from "@/lib/accountant-package";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";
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
  if (!(await authorize("books.export"))) {
    return { success: false, error: "forbidden" };
  }
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) return { success: false, error: "invalidPeriod" };
  const ctx = await getToolContext(session);
  if (isFuturePeriod(parsed.data, todayInZone(ctx.now(), ctx.timeZone))) {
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
