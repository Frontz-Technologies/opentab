import { vi, describe, it, expect } from "vitest";
import elMessages from "../messages/el.json";
import enMessages from "../messages/en.json";
import esMessages from "../messages/es.json";

vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
  getFormatter: vi.fn(),
}));
vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));

import { cardLines } from "@/app/(app)/documents/todo-list";
import { cardButtons, allowsAction } from "@/lib/inbox/card-actions";
import { groupKey, groupRank } from "@/lib/inbox/group-exceptions";
import type { ExceptionView } from "@/lib/inbox";

type Messages = Record<string, unknown>;
const MESSAGES = { en: enMessages, el: elMessages, es: esMessages };
const load = (locale: string) =>
  MESSAGES[locale as keyof typeof MESSAGES].documents as Messages;
const lookup = (m: Messages, key: string) =>
  key.split(".").reduce<unknown>((o, k) => (o as Messages)?.[k], m);
const en = load("en");
const t = ((key: string, vars: Record<string, unknown> = {}) => {
  const text = lookup(en, key);
  if (typeof text !== "string") throw new Error("missing text " + key);
  return text.replace(/\{(\w+)\}/g, (_m, n) => String(vars[n] ?? `{${n}}`));
}) as Parameters<typeof cardLines>[0];

const view = (over: Partial<ExceptionView> = {}) =>
  ({
    kind: "open_flag",
    flagKind: "suggested_match",
    flagDetail: {
      documentAmount: "90.00",
      canonicalAmount: "100.00",
      documentVat: null,
      canonicalVat: null,
      vatDiffers: false,
      reason: "suggested",
    },
    target: { expenseId: "d1", invoiceId: null, creditNoteId: null },
    reason: "amounts",
    related: {
      number: "EXP-0007",
      day: "2026-03-10",
      amount: "100.00",
      currency: "EUR",
    },
    candidates: [],
    candidatesCut: 0,
    ...over,
  }) as ExceptionView;
const fmt = { numberFormat: undefined, day: (d: string | null) => d };

const sortByGroup = <T extends Parameters<typeof groupRank>[0]>(rows: T[]) =>
  [...rows].sort((a, b) => groupRank(a) - groupRank(b));

describe("suggested_match card", () => {
  it("SG-16 says which expense it may be, and nothing else", () => {
    const lines = cardLines(
      t,
      view(),
      view().flagDetail,
      fmt,
      "suggested_match",
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Possibly the same as EXP-0007");
    expect(lines[0]).toContain("2026-03-10");
  });

  it("SG-16 has no line when the older expense is not shown", () => {
    const v = view({ related: null });
    expect(cardLines(t, v, v.flagDetail, fmt, "suggested_match")).toEqual([]);
  });

  it("SG-16 sits after possible_duplicate in the group order", () => {
    const rows = sortByGroup([
      { kind: "open_flag", flagKind: "number_conflict" },
      { kind: "open_flag", flagKind: "suggested_match" },
      { kind: "open_flag", flagKind: "possible_duplicate" },
    ] as ExceptionView[]).map((r) => groupKey(r));
    expect(rows).toEqual([
      "possible_duplicate",
      "suggested_match",
      "number_conflict",
    ]);
  });

  it("CA-1 shows Same document and Different, and only those run", () => {
    const card = {
      flagKind: "suggested_match",
      reason: "suggested",
      direction: "purchase",
      ownExpense: true,
      canUseSource: false,
    } as const;
    expect(cardButtons(card)).toEqual(["same_document", "different"]);
    expect(allowsAction(card, "same_document")).toBe(true);
    expect(allowsAction(card, "different")).toBe(true);
    expect(allowsAction(card, "dismiss")).toBe(false);
    expect(allowsAction(card, "keep")).toBe(false);
  });

  it.each(["en", "el", "es"])("QW-58 %s has every text", (locale) => {
    const m = load(locale);
    for (const key of [
      "todo.kind.suggested_match",
      "todo.suggested",
      "action.sameDocument",
      "action.different",
      "result.sameDocument",
      "notDraftable.draft_edited",
    ]) {
      expect(lookup(m, key), key).toBeTruthy();
    }
    const text = lookup(m, "todo.suggested") as string;
    for (const arg of ["{number}", "{day}", "{amount}"]) {
      expect(text).toContain(arg);
    }
  });
});

describe("suggested_match card beside an older one with no number", () => {
  const unnumbered = (counterparty?: string) =>
    view({
      related: {
        number: null,
        counterparty,
        day: "2026-03-10",
        amount: "124.00",
        currency: "EUR",
      },
    });
  const lines = (v: ExceptionView) =>
    cardLines(t, v, v.flagDetail, fmt, "suggested_match");

  it("names its supplier, date and amount in words, with no dash", () => {
    expect(lines(unnumbered("Supplier SA"))).toEqual([
      "Possibly the same as the expense from Supplier SA on 2026-03-10 (€124,00).",
    ]);
  });

  it("says it has no number when nobody is named", () => {
    expect(lines(unnumbered())).toEqual([
      "Possibly the same as an earlier expense with no number, of 2026-03-10 (€124,00).",
    ]);
  });
});
