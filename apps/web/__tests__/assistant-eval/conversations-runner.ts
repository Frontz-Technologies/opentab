import {
  generateText,
  wrapLanguageModel,
  type LanguageModel,
  type ModelMessage,
  type StopCondition,
  type ToolSet,
} from "ai";
import type { Db } from "@opentab/db";
import { contacts } from "@opentab/db/schema";
import { addContactTaxFields } from "@/lib/contacts";
import { getSystemPrompt } from "@/lib/assistant/system-prompt";
import { chatStepOptions } from "@/lib/assistant/chat-steps";
import { createTools } from "@/lib/assistant/tools";
import type { SessionContext } from "@/lib/session";
import {
  ORG_A,
  buildToolContext,
  setupToolDb,
} from "../helpers/tool-catalogue-db";
import type { LiveCase, TurnRecord } from "./conversations";

/** Most model calls in one run of the whole set. */
export const MAX_MODEL_CALLS = 80;

/**
 * Counts every request to the model, a retry or a failing one too, and refuses
 * the one after `max` before it reaches the provider.
 */
export function limitModelCalls(
  model: Parameters<typeof wrapLanguageModel>[0]["model"],
  max: number,
) {
  let count = 0;
  const check = () => {
    if (count >= max) throw new Error("model call limit reached");
    count++;
  };
  return {
    calls: () => count,
    model: wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: "v4",
        wrapGenerate: async ({ doGenerate }) => {
          check();
          return doGenerate();
        },
        wrapStream: async ({ doStream }) => {
          check();
          return doStream();
        },
      },
    }),
  };
}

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

const isCardCall = (c: { toolName: string; invalid?: boolean }) =>
  c.toolName === "createDraftInvoice" && !c.invalid;

const asksForCard: StopCondition<ToolSet> = ({ steps }) =>
  steps.at(-1)?.toolCalls.some(isCardCall) ?? false;

export type CaseRun = {
  failures: string[];
  turns: TurnRecord[];
  tokens: number;
};

/**
 * One conversation: the real prompt, the real tools and a PGlite database
 * with the case's contacts. It stops at the first draft invoice call, whose
 * card a person would decide, so no draft is created.
 */
export async function runCase(
  model: LanguageModel,
  c: LiveCase,
): Promise<CaseRun> {
  const { db, teardown } = await setupToolDb();
  try {
    const ids: Record<string, string> = {};
    for (const s of c.seeds) {
      const [row] = await db
        .insert(contacts)
        .values({
          orgId: ORG_A,
          displayName: s.name,
          city: s.city,
        })
        .returning({ id: contacts.id });
      if (s.vatNumber) {
        await addContactTaxFields(
          db,
          ORG_A,
          row.id,
          { vatNumber: s.vatNumber },
          "GR",
        );
      }
      ids[s.key] = row.id;
    }
    const base = buildToolContext({
      userId: SESSION.user.id,
      locale: "en",
      orgId: ORG_A,
      countryCode: "GR",
      baseCurrency: "EUR",
      role: "owner",
      channel: "agent",
      db: db as unknown as Db,
    });
    // The agent channel runs only with an agent actor.
    const ctx = { ...base, actor: { kind: "agent" as const, threadId: null } };
    const tools = createTools(ctx, { role: "owner" });
    const system = await getSystemPrompt(SESSION, "2026-07-15");
    const messages: ModelMessage[] = (c.history ?? []).map((m) =>
      "text" in m ? { role: m.role, content: m.text } : m,
    );
    const turns: TurnRecord[] = [];
    let tokens = 0;
    // A card in a later turn may use an id that an earlier turn searched for.
    const found: string[] = [];
    const options = chatStepOptions();
    for (const text of c.turns) {
      messages.push({ role: "user", content: text });
      const result = await generateText({
        model,
        system,
        messages,
        tools: tools as unknown as ToolSet,
        ...options,
        stopWhen: [options.stopWhen, asksForCard].flat(),
      });
      // `response.messages` holds the last step only; the model needs the search too.
      messages.push(...result.steps.flatMap((x) => x.response.messages));
      tokens += result.usage.totalTokens ?? 0;
      const parts = result.steps.flatMap((s) => s.content) as any[];
      found.push(
        ...parts
          .filter((p) => p.type === "tool-result" && p.toolName === "search")
          .flatMap((p) =>
            (p.output?.contacts ?? []).map((x: { id: string }) => x.id),
          ),
      );
      const record: TurnRecord = {
        calls: parts
          .filter((p) => p.type === "tool-call")
          .map((p) => ({ name: p.toolName, input: p.input })),
        card: null,
        foundIds: [...found],
        text: parts
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("\n"),
      };
      const asked = parts.find((p) => p.type === "tool-call" && isCardCall(p));
      if (asked) record.card = { name: asked.toolName, input: asked.input };
      turns.push(record);
      if (record.card) break;
    }
    return { failures: c.check(turns, ids), turns, tokens };
  } finally {
    await teardown();
  }
}
