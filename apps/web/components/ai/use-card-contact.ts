"use client";

import { useEffect, useState } from "react";

type CardContact = {
  name?: string | null;
  city?: string | null;
  taxIdEnd?: string | null;
};

export type LoadContact = (
  id: string,
) => Promise<
  { ok: true; data: CardContact } | { ok: false; error: { code: string } }
>;

type CardContactState =
  | { status: "loading" }
  | { status: "found"; contact: CardContact }
  | { status: "missing" }
  | { status: "failed" };

/**
 * The stored contact behind a card, read from the server by the id in the
 * stored input. A "not found" answer (also another organisation's id) and a
 * failed request stay apart, so the card can say which; `retry` asks again
 * after a failed request.
 */
export function useCardContact(
  id: string,
  load: LoadContact,
): CardContactState & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    state: CardContactState;
  } | null>(null);
  const key = `${id}:${attempt}`;

  useEffect(() => {
    if (!id) return;
    let live = true;
    load(id)
      .then((r) => {
        if (!live) return;
        setResult({
          key,
          state: r.ok
            ? { status: "found", contact: r.data }
            : {
                status: r.error.code === "not_found" ? "missing" : "failed",
              },
        });
      })
      .catch(() => live && setResult({ key, state: { status: "failed" } }));
    return () => {
      live = false;
    };
  }, [id, key, load]);

  const retry = () => setAttempt((n) => n + 1);
  if (!id) return { status: "missing", retry };
  return {
    ...(result?.key === key ? result.state : { status: "loading" }),
    retry,
  };
}
