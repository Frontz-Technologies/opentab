import { vi, describe, it, expect } from "vitest";
import { createFormatter } from "use-intl";
import enMessages from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
  getFormatter: vi.fn(),
}));
vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));

import { cardLines, showsMismatchLine } from "@/app/(app)/documents/todo-list";
import { REVIEW_REASONS } from "@/lib/inbox/reconcile-types";
import { formatDay } from "@/app/(app)/documents/format-day";
import type { ExceptionView } from "@/lib/inbox";

type Messages = Record<string, unknown>;
const en = enMessages.documents as Messages;
const lookup = (key: string) =>
  key.split(".").reduce<unknown>((o, k) => (o as Messages)?.[k], en) as string;
const t = ((key: string, vars: Record<string, unknown> = {}) => {
  const text = lookup(key);
  if (typeof text !== "string") throw new Error("missing text " + key);
  return text.replace(/\{(\w+)\}/g, (_m, n) => String(vars[n] ?? `{${n}}`));
}) as Parameters<typeof cardLines>[0];
const fmt = { numberFormat: undefined, day: (d: string | null) => d };

const view = (over: Partial<ExceptionView> = {}): ExceptionView => ({
  kind: "open_flag",
  expenseId: null,
  relatedDocumentId: null,
  related: null,
  recordRef: null,
  invoiceId: null,
  creditNoteId: null,
  inboxItemId: "d1",
  flagId: "f1",
  flagKind: "possible_duplicate",
  flagDetail: null,
  date: null,
  number: "A1",
  counterparty: null,
  amount: "124.00",
  currency: "EUR",
  documentCurrency: "EUR",
  fileName: null,
  recordKind: null,
  draftBlockedBy: null,
  readState: null,
  recordSource: null,
  reviewReason: null,
  target: { expenseId: null, invoiceId: null, creditNoteId: null },
  reason: "amounts",
  candidates: [],
  buttons: [],
  candidatesCut: 0,
  sourceChange: null,
  undo: null,
  ...over,
});

const detail = (over: Record<string, unknown> = {}) => ({
  documentAmount: "130.00",
  canonicalAmount: "124.00",
  documentVat: null,
  canonicalVat: null,
  vatDiffers: false,
  ...over,
});

type Diff = {
  field: "date" | "currency" | "amount";
  ours: string;
  theirs: string;
};
const FLAG_KINDS = [
  "amount_mismatch",
  "possible_duplicate",
  "number_conflict",
  "source_review",
] as const;
const DIFF_SETS: Diff[][] = [
  [],
  [
    { field: "date", ours: "2026-03-12", theirs: "2026-03-10" },
    { field: "currency", ours: "USD", theirs: "EUR" },
  ],
];

const mkCandidates = (n: number, differences?: Diff[]) =>
  Array.from({ length: n }, (_, i) => ({
    number: "N" + (i + 1),
    day: "2026-03-10",
    amount: "100.00",
    currency: "EUR",
    differences: differences ?? [
      { field: "amount" as const, ours: "100.00", theirs: "90.00" },
    ],
  }));

const linesOf = (row: ExceptionView, key: string, f = fmt) =>
  cardLines(t, row, row.flagDetail, f, key);
const ownCard = (flagKind: string, over: Partial<ExceptionView> = {}) =>
  view({
    flagKind,
    expenseId: "e1",
    target: { expenseId: "e1", invoiceId: null, creditNoteId: null },
    ...over,
  });

describe("cardLines", () => {
  it("TX-4: prints the sentence, one differences line and the amounts line per kind and reason", () => {
    for (const flagKind of FLAG_KINDS) {
      for (const reason of REVIEW_REASONS) {
        for (const differences of DIFF_SETS) {
          const row = ownCard(flagKind, {
            flagDetail: detail({ reason, differences }),
          });
          const lines = linesOf(row, flagKind);
          const label = `${flagKind} ${reason} ${differences.length}`;
          expect(lines.length, label).toBeGreaterThan(0);
          for (const line of lines) {
            expect(line, label).not.toBe("");
            expect(line, label).not.toMatch(/todo\.|\{\w+\}/);
            expect(
              line.includes("Currency:") && line.includes("Yours: "),
              label,
            ).toBe(false);
          }
          expect(lines[0], label).toBe(lookup(`todo.decision.${reason}`));
          if (differences.length > 0) {
            expect(lines, label).toContain(
              "Date: yours 2026-03-12, source 2026-03-10 · Currency: yours USD, source EUR",
            );
          }
          expect(
            lines.some((line) => line.startsWith("Yours: ")),
            label,
          ).toBe(showsMismatchLine(flagKind));
        }
      }
    }
  });

  it("never joins the differences and the amounts into one string", () => {
    const row = ownCard("amount_mismatch", {
      flagDetail: detail({
        reason: "values_differ",
        differences: DIFF_SETS[1],
      }),
    });
    expect(linesOf(row, "amount_mismatch").length).toBeGreaterThanOrEqual(3);
  });

  it("TX-7: several without candidates is the sentence alone", () => {
    const row = view({ flagDetail: detail({ reason: "several" }) });
    expect(linesOf(row, "possible_duplicate")).toEqual([
      lookup("todo.decision.several"),
    ]);
  });

  it("a cancelled card with no detail says what its target is", () => {
    const none = view({ flagKind: "cancelled_in_source" });
    expect(linesOf(none, "cancelled_in_source")).toEqual([
      lookup("todo.cancelled.noTarget"),
    ]);
    const kept = ownCard("cancelled_in_source");
    expect(linesOf(kept, "cancelled_in_source")).toEqual([
      lookup("todo.cancelled.kept"),
    ]);
  });

  it("lists five candidates, counts the rest, and prints a bare label when nothing differs", () => {
    const seven = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(7),
    });
    const lines = linesOf(seven, "possible_duplicate");
    expect(lines).toHaveLength(1 + 5 + 1);
    expect(lines[1]).toMatch(
      /^N1 · 2026-03-10 · .* - Amount: yours .*100.*source .*90/,
    );
    expect(lines.at(-1)).toBe("and 2 more");

    const five = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(5),
    });
    const fiveLines = linesOf(five, "possible_duplicate");
    expect(fiveLines).toHaveLength(1 + 5);
    expect(fiveLines.at(-1)).toMatch(/^N5 · /);

    const bare = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(1, []),
    });
    const bareLines = linesOf(bare, "possible_duplicate");
    expect(bareLines[1]).toMatch(/^N1 · 2026-03-10 · /);
    expect(bareLines[1]).not.toContain(" - ");
  });

  it("TX-5: days go through fmt.day, in differences and candidates", () => {
    const local = {
      numberFormat: undefined,
      day: (d: string | null) => (d === "2026-03-10" ? "10 Mar 2026" : d),
    };
    const row = ownCard("amount_mismatch", {
      flagDetail: detail({
        reason: "values_differ",
        differences: [
          { field: "date", ours: "2026-03-10", theirs: "2026-03-12" },
        ],
      }),
    });
    const lines = linesOf(row, "amount_mismatch", local);
    expect(lines).toContain("Date: yours 10 Mar 2026, source 2026-03-12");
    for (const line of lines) expect(line).not.toMatch(/2026-03-10/);

    const dup = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(1),
    });
    const dupLines = linesOf(dup, "possible_duplicate", local);
    expect(dupLines[1]).toContain("10 Mar 2026");
    for (const line of dupLines) expect(line).not.toMatch(/2026-03-10/);
  });

  it.each(["en", "el", "es"])(
    "TX-5: no line holds an ISO day in %s, the day is the locale's medium date",
    (locale) => {
      const format = createFormatter({ locale, timeZone: "UTC" });
      const local = {
        numberFormat: undefined,
        day: (d: string | null) => formatDay(d, format),
      };
      const row = ownCard("amount_mismatch", {
        flagDetail: detail({
          reason: "values_differ",
          differences: [
            { field: "date", ours: "2026-03-10", theirs: "2026-03-12" },
          ],
        }),
        candidates: mkCandidates(1),
      });
      const text = linesOf(row, "amount_mismatch", local).join("\n");
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      const medium = new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date("2026-03-10T00:00:00Z"));
      expect(text).toContain(medium);
    },
  );

  it("counts the candidates the flag did not keep", () => {
    const row = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(5),
      candidatesCut: 25,
    });
    expect(linesOf(row, "possible_duplicate").at(-1)).toBe("and 25 more");
  });

  it("adds the candidates past five to the ones the flag did not keep", () => {
    const row = view({
      flagDetail: detail({ reason: "several" }),
      candidates: mkCandidates(7),
      candidatesCut: 3,
    });
    expect(linesOf(row, "possible_duplicate").at(-1)).toBe("and 5 more");
  });

  it("never prints the amounts line when both amounts are equal, in any kind", () => {
    for (const flagKind of FLAG_KINDS) {
      const row = ownCard(flagKind, {
        flagDetail: detail({
          reason: "several",
          documentAmount: "50.00",
          canonicalAmount: "50.00",
        }),
      });
      const lines = linesOf(row, flagKind);
      expect(
        lines.some((l) => l.startsWith("Yours: ")),
        flagKind,
      ).toBe(false);
      expect(lines, flagKind).toEqual([lookup("todo.decision.several")]);
    }
  });

  it("keeps the VAT line when only the VAT differs", () => {
    const row = ownCard("amount_mismatch", {
      flagDetail: detail({
        reason: "values_differ",
        documentAmount: "124.00",
        canonicalAmount: "124.00",
        documentVat: "24.00",
        canonicalVat: "0.00",
        vatDiffers: true,
      }),
    });
    const lines = linesOf(row, "amount_mismatch");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^VAT: yours .*0[.,]00.*source .*24[.,]00/);
  });
});

describe("a record that could not be read", () => {
  it("is named by its MARK", () => {
    const row = view({
      kind: "unprocessed_source_record",
      recordRef: "400000000000002",
    });
    expect(cardLines(t, row, null, fmt, "unprocessed_source_record")).toEqual([
      "MARK 400000000000002",
    ]);
  });
});
