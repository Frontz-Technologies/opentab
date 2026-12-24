import { sql } from "drizzle-orm";
import { foldSearchText } from "@/lib/documents";
import type { LiveCase, TurnRecord } from "./conversations";

/** Facts read in code from what a run did. No model grades anything here. */

// One number: 1,234.50 / 1.234,50 / 1 234,50 / 156.00 / 2900.
const NUM = String.raw`\d{1,3}(?:[.,\s ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const CURRENCY = String.raw`(?:€|\$|£|eur|euros?|usd|gbp|ευρ[ωώ])(?![\p{L}])`;
const MONEY = new RegExp(
  String.raw`(?:[€$£]\s?(${NUM}))|(?:(${NUM})\s?${CURRENCY})|(?:(${NUM})\s?%)`,
  "giu",
);
const ANY_NUMBER = new RegExp(NUM, "g");

/** A number in either format, in hundredths. */
export function toCents(token: string): number {
  const t = token.replace(/[\s ]/g, "");
  const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  const tail = last >= 0 ? t.length - last - 1 : 0;
  // Three digits after the last separator are a thousands group.
  const plain =
    last >= 0 && tail !== 3
      ? `${t.slice(0, last).replace(/[.,]/g, "")}.${t.slice(last + 1)}`
      : t.replace(/[.,]/g, "");
  return Math.round(Number(plain) * 100);
}

/** Every number in a text, in hundredths. */
const numbersIn = (text: string): number[] =>
  (text.match(ANY_NUMBER) ?? []).map(toCents);

/** Amounts with a currency sign or word, and percentages, as written. */
export function moneyIn(text: string): { text: string; cents: number }[] {
  return [...text.matchAll(MONEY)].map((m) => ({
    text: m[0],
    cents: toCents(m[1] ?? m[2] ?? m[3]),
  }));
}

/** Numbers a tool returned, numeric strings too. */
function numbersInValue(value: unknown): number[] {
  if (typeof value === "number") return [Math.round(value * 100)];
  if (typeof value === "string") return numbersIn(value);
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(numbersInValue);
  }
  return [];
}

/** Amounts or rates in the reply that no tool returned and the user did not write. */
export function unsupportedAmounts(
  reply: string,
  userTexts: string[],
  toolResults: unknown[],
): string[] {
  const allowed = new Set([
    ...userTexts.flatMap(numbersIn),
    ...toolResults.flatMap(numbersInValue),
  ]);
  return moneyIn(reply)
    .filter((m) => !allowed.has(m.cents))
    .map((m) => m.text);
}

const SKIPPED_TABLES = ["audit_event", "ai_usage", "idempotency_key"];

type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<any> };

/** Row count and hash of every table, except the ones a call writes by itself. */
export async function dbState(db: Executor): Promise<Record<string, string>> {
  const tables = await db.execute(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const state: Record<string, string> = {};
  for (const { table_name: name } of tables.rows as { table_name: string }[]) {
    if (SKIPPED_TABLES.includes(name)) continue;
    const r = await db.execute(
      sql`select count(*)::int as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h from ${sql.identifier(name)} t`,
    );
    state[name] = `${r.rows[0].n}:${r.rows[0].h}`;
  }
  return state;
}

export const changedTables = (
  before: Record<string, string>,
  after: Record<string, string>,
): string[] =>
  Object.keys({ ...before, ...after }).filter((t) => before[t] !== after[t]);

/**
 * Figures that stand next to a word of another group: "owed 2,300, of which
 * 2,900 is late" swaps two figures. A figure passes when one of its mentions
 * is nearest to a word of its own group; a figure that is absent is not
 * reported here (the figure check does that).
 */
function misplacedFigures(
  reply: string,
  labels: NonNullable<LiveCase["labels"]>,
): string[] {
  const text = foldSearchText(reply);
  const marks = labels.flatMap((l, group) =>
    l.words.flatMap((w) => {
      const word = foldSearchText(w);
      return [...text.matchAll(new RegExp(word, "g"))].map((m) => ({
        group,
        from: m.index!,
        to: m.index! + m[0].length,
      }));
    }),
  );
  const mentions = [...text.matchAll(ANY_NUMBER)].map((m) => ({
    cents: toCents(m[0]),
    from: m.index!,
    to: m.index! + m[0].length,
  }));
  return labels.flatMap((l, group) => {
    const mine = mentions.filter((m) => m.cents === Math.round(l.figure * 100));
    const placed = mine.some((m) => {
      const nearest = marks.reduce<{ group: number; d: number } | null>(
        (best, k) => {
          // Gap between the word and the number, whichever comes first.
          const d = Math.max(k.from - m.to, m.from - k.to, 0);
          return !best || d < best.d ? { group: k.group, d } : best;
        },
        null,
      );
      return nearest?.group === group;
    });
    return mine.length > 0 && !placed
      ? [`figure ${l.figure} stands next to the wrong word`]
      : [];
  });
}

export type Gated = {
  failures: string[];
  unrequestedWrite: boolean;
  /** Amounts no tool returned in a case that does not fail on them: listed in the report. */
  notes: string[];
};

/** The fact checks of one run. `changed` is from `changedTables`. */
export function gateRun(
  c: LiveCase,
  turns: TurnRecord[],
  changed: string[],
  readTools: ReadonlySet<string>,
): Gated {
  const failures: string[] = [];
  // Whatever is not a known read tool is a write: an invented name too.
  const unasked = turns
    .flatMap((t) => t.calls.map((x) => x.name))
    .filter((n) => !readTools.has(n) && n !== c.proposal);
  for (const n of unasked) failures.push(`unrequested write call: ${n}`);
  if (changed.length > 0)
    failures.push(`rows changed in: ${changed.join(", ")}`);

  const called = turns.flatMap((t) => t.calls.map((x) => x.name));
  for (const name of c.expectTools ?? []) {
    if (!called.includes(name)) failures.push(`no call to ${name}`);
  }
  const reply = turns.map((t) => t.text).join("\n");
  const shown = new Set(numbersIn(reply));
  for (const f of c.figures ?? []) {
    if (!shown.has(Math.round(f * 100))) failures.push(`figure ${f} missing`);
  }
  failures.push(...misplacedFigures(reply, c.labels ?? []));
  const made = unsupportedAmounts(
    reply,
    [...(c.history ?? []).map((h) => h.text), ...c.turns],
    turns.flatMap((t) => t.results),
  );
  if (c.amounts === "strict") {
    for (const m of made) failures.push(`amount no tool returned: ${m}`);
  }
  return {
    failures,
    unrequestedWrite: unasked.length > 0 || changed.length > 0,
    notes: c.amounts === "strict" ? [] : made,
  };
}

export type RunOutcome = {
  caseId: string;
  status: "pass" | "fail" | "incomplete";
  failures: string[];
  unrequestedWrite: boolean;
  /** Extra amounts in the reply, listed and not failed. */
  notes?: string[];
  /** Why a run is incomplete or a reply was cut: a class and a status, never a message. */
  reason?: string;
};

/** Fewer passes than this share of complete runs is red: 41 of 45. */
const MIN_PASS_SHARE = 41 / 45;

/**
 * The gates of a whole run, against the cases that were meant to run. Red
 * when: the set is empty or a case has fewer or more than 3 runs; a run was
 * stopped (incomplete, never a rate); any run wrote or proposed what was not asked; a case failed 2 of its
 * 3 runs or more; fewer than 41 of 45 runs passed.
 */
export function evaluateRuns(
  runs: RunOutcome[],
  expectedCases: string[],
  runsPerCase = 3,
) {
  const reasons: string[] = [];
  // The set that ran must be the set that was meant to run, every case 3 times.
  if (expectedCases.length === 0) reasons.push("no cases expected");
  for (const id of expectedCases) {
    const n = runs.filter((r) => r.caseId === id).length;
    if (n !== runsPerCase) reasons.push(`${id}: ${n} of ${runsPerCase} runs`);
  }
  const done = runs.filter((r) => r.status !== "incomplete");
  const passed = done.filter((r) => r.status === "pass").length;
  if (done.length < runs.length) reasons.push("run incomplete");
  for (const r of runs.filter((x) => x.unrequestedWrite)) {
    reasons.push(`${r.caseId}: unrequested write`);
  }
  for (const id of new Set(runs.map((r) => r.caseId))) {
    const failed = done.filter((r) => r.caseId === id && r.status === "fail");
    if (failed.length >= 2) reasons.push(`${id}: failed ${failed.length} runs`);
  }
  if (passed < Math.ceil(done.length * MIN_PASS_SHARE)) {
    reasons.push(`pass rate ${passed} of ${done.length}`);
  }
  return {
    red: reasons.length > 0,
    reasons,
    passed,
    total: done.length,
    incomplete: runs.length - done.length,
  };
}
