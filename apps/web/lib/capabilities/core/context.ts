import { eq } from "drizzle-orm";
import { users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { getCountryProvider } from "@/lib/country";
import { currentTraceId } from "@/lib/logging";
import { getPrincipalContext, type Principal } from "@/lib/permissions";
import type { Surface } from "./define";

export type Actor =
  | { kind: "user" }
  | { kind: "agent"; threadId: string | null }
  | { kind: "mcp_client"; clientId: string }
  | { kind: "system"; job: string };

/** Who runs a capability, from where, and the facts it needs. */
export type ExecutionContext = {
  principal: Principal;
  actor: Actor;
  channel: Surface;
  approvalMode: "manual" | "auto" | null;
  approvalId: string | null;
  idempotencyKey: string | null;
  org: {
    countryCode: string | null;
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
   * Runs after commit, in order; not on a dry run. Each hook runs in its own
   * tenant transaction and gets that transaction's `db`.
   */
  afterCommit(fn: (db: Db) => unknown): void;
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
  idempotencyKey?: string | null;
  countryCode: string | null;
  baseCurrency: string;
  locale: string;
  timeZone?: string | null;
  /** Used while the saved zone is still the column default, "UTC". */
  defaultTimeZone?: string | null;
  traceId?: string | null;
  now?: () => Date;
  db: Db;
};

/** Pure builder. The web builder and tests use it; nothing else builds. */
export function buildContext(input: BuildContextInput): ExecutionContext {
  return {
    principal: input.principal,
    actor: input.actor ?? { kind: "user" },
    channel: input.channel ?? "web",
    approvalMode: input.approvalMode ?? null,
    approvalId: input.approvalId ?? null,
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
    db: input.db,
  };
}

/** Context for the signed-in user. Throws `Unauthorized` with no session. */
export async function contextForWeb(): Promise<ExecutionContext> {
  const facts = await getPrincipalContext();
  const [user] = await sharedDb
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, facts.principal.userId))
    .limit(1);
  return buildContext({
    ...facts,
    timeZone: user?.timezone,
    defaultTimeZone: getCountryProvider(facts.countryCode).defaultTimeZone,
    traceId: currentTraceId() ?? null,
    db: sharedDb,
  });
}
