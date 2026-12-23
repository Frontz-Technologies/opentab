import { UnrecoverableError, type Job } from "bullmq";
import { z } from "zod";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { inOrg, type InOrgOptions } from "@/lib/tenancy";
import { system, type SystemLookups } from "@/lib/tenancy/system";

const log = createLogger("jobs");

/** `inOrg` bound to one organisation. */
type BoundInOrg = <T>(
  fn: (db: Db) => Promise<T>,
  options?: InOrgOptions & { orgId?: string; userId?: string | null },
) => Promise<T>;

export class JobOrgMismatchError extends Error {
  constructor() {
    super("A job may only open a scope for its own organisation.");
    this.name = "JobOrgMismatchError";
  }
}

function bindInOrg(orgId: string): BoundInOrg {
  return (fn, { orgId: other, userId, ...options } = {}) => {
    if (other !== undefined && other !== orgId) {
      log.error("jobs.tenant_org_mismatch", { orgId });
      throw new JobOrgMismatchError();
    }
    return inOrg({ orgId, userId }, fn, options);
  };
}

/** The minimum an org job's payload must carry. */
export const orgPayloadSchema = z.looseObject({ orgId: z.uuid() });

export type OrgJobContext = { orgId: string; inOrg: BoundInOrg; job: Job };

/**
 * A job for one organisation. A payload without a valid `orgId` fails at once
 * and never retries, before any query runs. The handler gets `inOrg` bound to
 * the job's organisation.
 */
export function defineOrgJob<S extends z.ZodType<{ orgId: string }>, R>(
  queue: string,
  schema: S,
  handler: (data: z.output<S>, ctx: OrgJobContext) => Promise<R>,
): (job: Job) => Promise<R> {
  return async (job) => {
    const org = z.object({ orgId: z.uuid() }).safeParse(job.data);
    if (!org.success) {
      log.error("jobs.missing_org", { queue, jobId: job.id });
      throw new UnrecoverableError("missing_org");
    }
    const parsed = schema.safeParse(job.data);
    if (!parsed.success) {
      log.error("jobs.invalid_payload", { queue, jobId: job.id });
      throw new UnrecoverableError("invalid_payload");
    }
    const { orgId } = org.data;
    return handler(parsed.data, { orgId, inOrg: bindInOrg(orgId), job });
  };
}

export type SystemJobContext = {
  system: SystemLookups;
  job: Job;
  /**
   * Runs `fn` for each organisation in turn with `inOrg` bound to it. One
   * organisation that throws is logged with its id and does not stop the rest.
   */
  forEachOrg: (
    orgIds: Iterable<string>,
    fn: (orgId: string, inOrg: BoundInOrg) => Promise<void>,
  ) => Promise<{ failed: string[] }>;
};

/** A sweep across organisations: it reads routing ids through `system`. */
export function defineSystemJob<R>(
  queue: string,
  handler: (ctx: SystemJobContext) => Promise<R>,
): (job: Job) => Promise<R> {
  return (job) =>
    handler({
      system,
      job,
      forEachOrg: async (orgIds, fn) => {
        const failed: string[] = [];
        for (const orgId of orgIds) {
          try {
            await fn(orgId, bindInOrg(orgId));
          } catch (err) {
            failed.push(orgId);
            log.error("jobs.org_failed", {
              queue,
              orgId,
              errorMessage: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return { failed };
      },
    });
}
