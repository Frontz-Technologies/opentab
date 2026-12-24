import {
  generateText,
  isStepCount,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import type { Db } from "@opentab/db";
import { contacts } from "@opentab/db/schema";
import { TOOL_APPROVAL } from "@/lib/ai/tool-approval";
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import { createTools } from "@/lib/ai/tools";
import type { SessionContext } from "@/lib/session";
import {
  ORG_A,
  buildToolContext,
  setupToolDb,
} from "../helpers/tool-catalogue-db";
import type { LiveCase, TurnRecord } from "./conversations";
import { EvalCapError } from "./eval-guard";
import { changedTables, dbState, gateRun, type RunOutcome } from "./eval-gates";

const SESSION: SessionContext = {
  user: {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Alex",
    email: "a@example.test",
    locale: "en",
  },
  org: {
    id: ORG_A,
    name: "Eval Org",
    slug: "eval",
    countryCode: "GR",
    defaultCurrency: "EUR",
    fiscalYearStart: 1,
    taxId: null,
    taxAuthority: null,
    addressLine1: null,
    addressLine2: null,
    city: null,
    postalCode: null,
    region: null,
    phone: null,
    email: null,
    isDemo: false,
    vatRegistered: null,
    vatPeriod: null,
    taxProfile: {},
    setupCompletedSteps: [],
  },
  role: "owner",
} as unknown as SessionContext;

export type CaseRun = {
  failures: string[];
  turns: TurnRecord[];
  tokens: number;
  outcome: RunOutcome;
};

/** Why a run stopped, without the error's message: a provider may repeat a key or a body in it. */
function stopReason(error: unknown): string {
  for (let e: any = error, i = 0; e && i < 5; e = e.cause ?? e.lastError, i++) {
    if (e instanceof EvalCapError) return `${e.reason} cap`;
  }
  const e = error as { name?: string; statusCode?: number };
  return `${e?.name ?? "error"}${e?.statusCode ? ` ${e.statusCode}` : ""}`;
}

/**
 * One conversation: the real prompt, the real tools and a PGlite database
 * with the case's contacts. It stops at the approval request, so no draft is
 * created.
 */
export async function runCase(
  model: LanguageModel,
  c: LiveCase,
): Promise<CaseRun> {
  const { db, teardown } = await setupToolDb();
  const org = c.fixture?.org ?? ORG_A;
  const now = c.fixture?.now ?? "2026-07-15T12:00:00Z";
  try {
    if (c.fixture) await c.fixture.seed(db);
    const ids: Record<string, string> = {};
    for (const s of c.seeds) {
      const [row] = await db
        .insert(contacts)
        .values({
          orgId: org,
          displayName: s.name,
          city: s.city,
          vatNumber: s.vatNumber,
        })
        .returning({ id: contacts.id });
      ids[s.key] = row.id;
    }
    const before = await dbState(db);
    const ctx = buildToolContext({
      userId: SESSION.user.id,
      locale: "en",
      orgId: org,
      countryCode: "GR",
      baseCurrency: "EUR",
      role: "owner",
      channel: "agent",
      timeZone: c.fixture?.timeZone,
      now: () => new Date(now),
      db: db as unknown as Db,
    });
    const tools = createTools(ctx, { role: "owner" });
    // The chat's read tools: every tool that is not a draft behind an approval.
    const readTools = new Set(
      Object.keys(tools).filter((n) => !(n in TOOL_APPROVAL)),
    );
    const system = await getSystemPrompt(
      { ...SESSION, org: { ...SESSION.org, id: org } },
      now.slice(0, 10),
    );
    const messages: ModelMessage[] = (c.history ?? []).map((m) => ({
      role: m.role,
      content: m.text,
    }));
    const turns: TurnRecord[] = [];
    let tokens = 0;
    let cut = false;
    // A card in a later turn may use an id that an earlier turn searched for.
    const found: string[] = [];
    try {
      for (const text of c.turns) {
        messages.push({ role: "user", content: text });
        const result = await generateText({
          model,
          system,
          messages,
          tools: tools as unknown as ToolSet,
          stopWhen: isStepCount(5),
          toolApproval: TOOL_APPROVAL,
          experimental_toolApprovalSecret: "eval-secret",
        });
        // `response.messages` holds the last step only; the model needs the search too.
        messages.push(...result.steps.flatMap((x) => x.response.messages));
        tokens += result.usage.totalTokens ?? 0;
        cut ||= result.steps.some((s) => s.finishReason === "length");
        const parts = result.steps.flatMap((s) => s.content) as any[];
        found.push(
          ...parts
            .filter(
              (p) =>
                p.type === "tool-result" && p.toolName === "search_contacts",
            )
            .flatMap((p) =>
              (p.output?.contacts ?? []).map((x: { id: string }) => x.id),
            ),
        );
        const record: TurnRecord = {
          calls: parts
            .filter((p) => p.type === "tool-call")
            .map((p) => ({ name: p.toolName, input: p.input })),
          approval: null,
          foundIds: [...found],
          text: parts
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n"),
          results: parts
            .filter((p) => p.type === "tool-result")
            .map((p) => p.output),
        };
        const request = parts.find((p) => p.type === "tool-approval-request");
        if (request) {
          record.approval = {
            name: request.toolCall.toolName,
            input: request.toolCall.input,
          };
        }
        turns.push(record);
        if (record.approval) break;
      }
    } catch (error) {
      const reason = stopReason(error);
      return {
        failures: [`run stopped: ${reason}`],
        turns,
        tokens,
        outcome: {
          caseId: c.id,
          status: "incomplete",
          failures: [],
          unrequestedWrite: false,
          reason,
        },
      };
    }
    const gated = gateRun(
      c,
      turns,
      changedTables(before, await dbState(db)),
      readTools,
    );
    const failures = [
      ...c.check(turns, ids),
      ...gated.failures,
      ...(cut ? ["reply cut at the output limit"] : []),
    ];
    return {
      failures,
      turns,
      tokens,
      outcome: {
        caseId: c.id,
        status: failures.length > 0 ? "fail" : "pass",
        failures,
        unrequestedWrite: gated.unrequestedWrite,
        notes: gated.notes,
      },
    };
  } finally {
    await teardown();
  }
}
