"use client";

import { useEffect, useState } from "react";

export type CardContact = {
  name: string;
  city: string | null;
  taxIdEnd: string | null;
  nameCount: number;
};

export type LoadContact = (
  id: string,
) => Promise<{ ok: true; data: CardContact } | { ok: false }>;

export type CardContactState =
  | { status: "none" }
  | { status: "loading" }
  | { status: "found"; contact: CardContact }
  | { status: "missing" }
  | { status: "failed" };

/**
 * The stored contact behind a card, read from the server by the id in the
 * stored input. A "not found" answer (also another organisation's id) and a
 * failed request stay apart, so the card can say which.
 */
export function useCardContact(
  id: string,
  load: LoadContact,
): CardContactState {
  const [result, setResult] = useState<{
    id: string;
    state: CardContactState;
  } | null>(null);

  useEffect(() => {
    if (!id) return;
    let live = true;
    load(id)
      .then((r) => {
        if (!live) return;
        setResult({
          id,
          state: r.ok
            ? { status: "found", contact: r.data }
            : {
                status:
                  (r as { error?: { code?: string } }).error?.code ===
                  "not_found"
                    ? "missing"
                    : "failed",
              },
        });
      })
      .catch(() => live && setResult({ id, state: { status: "failed" } }));
    return () => {
      live = false;
    };
  }, [id, load]);

  if (!id) return { status: "missing" };
  return result?.id === id ? result.state : { status: "loading" };
}
