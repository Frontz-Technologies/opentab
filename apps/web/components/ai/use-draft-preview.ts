"use client";

import { useEffect, useState } from "react";

export type DraftFigures = {
  dueDate: string | null;
  currency: string;
  baseCurrency: string;
  exchangeRate: string;
  netTotal: string;
  vatTotal: string;
  total: string;
};

export type LoadDraft = (
  input: unknown,
) => Promise<{ ok: true; data: DraftFigures } | { ok: false }>;

type DraftPreview =
  | { status: "loading" }
  | { status: "found"; figures: DraftFigures }
  | { status: "failed" };

/**
 * What the server will save for this input: the due date, the rate and the
 * totals, none of which the input states. `retry` asks again after a failure.
 */
export function useDraftPreview(
  input: unknown,
  load: LoadDraft,
): DraftPreview & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    state: DraftPreview;
  } | null>(null);
  const asked = input === null ? "" : JSON.stringify(input);
  const key = `${asked}:${attempt}`;

  useEffect(() => {
    if (!asked) return;
    let live = true;
    load(JSON.parse(asked))
      .then((r) => {
        if (!live) return;
        setResult({
          key,
          state: r.ok
            ? { status: "found", figures: r.data }
            : { status: "failed" },
        });
      })
      .catch(() => live && setResult({ key, state: { status: "failed" } }));
    return () => {
      live = false;
    };
  }, [asked, key, load]);

  return {
    ...(result?.key === key ? result.state : { status: "loading" }),
    retry: () => setAttempt((n) => n + 1),
  };
}
