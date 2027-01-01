import { eq } from "drizzle-orm";
import { orgMemberships, organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { getCountryProvider } from "@/lib/country";
import { currentTraceId } from "@/lib/logging";
import { companyZone } from "@/lib/inbox";
import type { QueueName } from "@/lib/jobs";
import { inOrg, inUser } from "@/lib/tenancy";
import type { Principal } from "@/lib/permissions";
import { todayInZone } from "@/lib/reports";
import type { Surface } from "./define";
import { unopened } from "./scope";
import { CapabilityError } from "./errors";

export type Actor =
  | { kind: "user" }
  | { kind: "agent"; threadId: string | null }
  | { kind: "mcp_client"; clientId: string }
  | { kind: "system"; job: string };

/** The signed-in person behind the call. A job has none: its call is refused. */
export function userOf(ctx: Pick<ExecutionContext, "principal">): string {
  const { userId } = ctx.principal;
  if (!userId) {
    throw new CapabilityError("forbidden", "This needs a signed-in user");
  }
  return userId;
}

/** Who runs a capability, from where, and the facts it needs. */
export type ExecutionContext = {
  principal: Principal;
  actor: Actor;
  channel: Surface;
  approvalMode: "manual" | "auto" | null;
  approvalId: string | null;
  /** The revision of the proposal the user saw; with `approvalId` and `approvalBy`. */
  approvalRevision: number | null;
  approvalBy: "user" | "auto" | null;
  idempotencyKey: string | null;
  org: {
    countryCode: string;
    baseCurrency: string;
    timeZone: string;
    locale: string;
  };
  traceId: string | null;
  now: () => Date;
  db: Db;
};

/** What a handler receives: `db` is the command's transaction. */
export type HandlerContext = ExecutionContext & {
  dryRun: boolean;
  /**
   * Runs after commit, in order; not on a dry run. A hook runs with no open
   * transaction, so it may call out (mail, queue). Its database work goes
   * through the bound `inOrg`, which opens a tenant transaction for that
   * organisation and nothing else.
   *
   * A hook's failure is the call's answer: its CapabilityError, or else
   * `unavailable`. Pass `optional` when the person loses nothing by it; the
   * failure is then logged only.
   */
  afterCommit(
    fn: (scope: HookScope) => unknown,
    options?: { optional: true },
  ): void;
  inOrg: HookScope["inOrg"];
};

/** What an after-commit hook gets: tenant transactions for its own DB work. */
export type HookScope = {
  inOrg<T>(fn: (db: Db) => Promise<T>): Promise<T>;
};

function validZone(zone: string | null | undefined): string {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

export type BuildContextInput = {
  principal: Principal;
  actor?: Actor;
  channel?: Surface;
  approvalMode?: ExecutionContext["approvalMode"];
  approvalId?: string | null;
  approvalRevision?: number | null;
  approvalBy?: "user" | "auto" | null;
  idempotencyKey?: string | null;
  countryCode: string;
  baseCurrency: string;
  locale: string;
  timeZone?: string | null;
  /** Used while the saved zone is still the column default, "UTC". */
  defaultTimeZone?: string | null;
  traceId?: string | null;
  now?: () => Date;
  /** The pool the scopes open on; the app pool when unset. */
  db?: Db;
};

/** Pure builder. The web context and tests use it; nothing else builds. */
export function buildContext(input: BuildContextInput): ExecutionContext {
  return {
    principal: input.principal,
    actor: input.actor ?? { kind: "user" },
    channel: input.channel ?? "web",
    approvalMode: input.approvalMode ?? null,
    approvalId: input.approvalId ?? null,
    approvalRevision: input.approvalRevision ?? null,
    approvalBy: input.approvalBy ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    org: {
      countryCode: input.countryCode,
      baseCurrency: input.baseCurrency,
      timeZone: validZone(
        input.timeZone && input.timeZone !== "UTC"
          ? input.timeZone
          : (input.defaultTimeZone ?? input.timeZone),
      ),
      locale: input.locale,
    },
    traceId: input.traceId ?? null,
    now: input.now ?? (() => new Date()),
    db: input.db ?? unopened,
  };
}

/** The same agent context for one chat thread. Refuses any other channel. */
export function forThread(
  ctx: ExecutionContext,
  threadId: string,
): ExecutionContext {
  if (ctx.channel !== "agent") {
    throw new CapabilityError(
      "forbidden",
      "forThread needs an agent channel context",
    );
  }
  return { ...ctx, actor: { kind: "agent", threadId } };
}

/**
 * Context for a user named by a verified MCP token, not a browser session.
 * Null when the user has no organisation or no longer exists.
 */
export async function contextForMcp(
  userId: string,
  clientId: string,
  testDb?: Db,
): Promise<ExecutionContext | null> {
  // One read-only scope for the token's user: the rows that name the user's
  // organisation, read before it is known.
  const found = await inUser(
    userId,
    async (conn) => {
      const [membership] = await conn
        .select()
        .from(orgMemberships)
        .where(eq(orgMemberships.userId, userId))
        .limit(1);
      if (!membership) return null;
      const [org] = await conn
        .select()
        .from(organisations)
        .where(eq(organisations.id, membership.orgId))
        .limit(1);
      const [user] = await conn
        .select({
          locale: users.locale,
          timezone: users.timezone,
          isDemo: users.isDemo,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return org && user ? { membership, org, user } : null;
    },
    { base: testDb, readOnly: true },
  );
  if (!found) return null;
  const { membership, org, user } = found;
  return buildContext({
    principal: {
      orgId: org.id,
      userId,
      role: membership.role as Principal["role"],
      demo: user.isDemo,
    },
    actor: { kind: "mcp_client", clientId },
    channel: "mcp",
    countryCode: org.countryCode,
    baseCurrency: org.defaultCurrency,
    locale: user.locale,
    timeZone: user.timezone,
    defaultTimeZone: getCountryProvider(org.countryCode).defaultTimeZone,
    traceId: currentTraceId() ?? null,
    db: testDb,
  });
}

/**
 * Context of a job for one organisation: no user, role `system`, channel `job`.
 * It opens a transaction: a run over many records builds it once.
 */
export async function contextForJob(
  orgId: string,
  job: QueueName,
  testDb?: Db,
): Promise<ExecutionContext> {
  const { org, timeZone } = await inOrg(
    { orgId },
    async (conn) => {
      const [org] = await conn
        .select()
        .from(organisations)
        .where(eq(organisations.id, orgId));
      if (!org) {
        throw new Error(`contextForJob: organisation ${orgId} does not exist`);
      }
      return { org, timeZone: await companyZone(conn, orgId) };
    },
    { base: testDb, readOnly: true },
  );
  return buildContext({
    principal: { orgId, userId: null, role: "system", demo: org.isDemo },
    actor: { kind: "system", job },
    channel: "job",
    countryCode: org.countryCode,
    baseCurrency: org.defaultCurrency,
    locale: "en",
    timeZone,
    traceId: currentTraceId() ?? null,
    db: testDb ?? sharedDb,
  });
}

/** Today's date (YYYY-MM-DD) in the context's zone. */
export function todayFor(ctx: ExecutionContext): string {
  return todayInZone(ctx.now(), ctx.org.timeZone);
}
