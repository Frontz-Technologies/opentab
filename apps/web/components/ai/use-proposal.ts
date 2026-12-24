"use client";

import { useEffect, useRef, useState } from "react";
import type {
  CardModel,
  ErrorView,
  LoadReply,
  Prim,
  ProposalApi,
  Reply,
} from "./proposal-model";

export type Mode = "view" | "edit" | "reject";

export type ProposalView =
  | { phase: "loading" }
  | { phase: "error"; error: ErrorView }
  | {
      phase: "ready";
      card: CardModel;
      mode: Mode;
      /** The answer was taken but the card could not be read again. */
      applied?: "done" | "rejected";
      notice?: "changed" | "saved";
      error?: ErrorView;
    };

const internal: ErrorView = { code: "internal" };

const viewOf = (
  r: LoadReply | null,
  notice?: "changed" | "saved",
): ProposalView =>
  r?.ok
    ? { phase: "ready", card: r.card, mode: "view", notice }
    : { phase: "error", error: r ? r.error : internal };

/**
 * The state of one proposal card. The row is the one source: after every
 * answer the card is read again, so it shows what is stored. A second call
 * while one runs is ignored (a ref, so two clicks in one tick count once).
 */
export function useProposal(id: string, api: ProposalApi, initial?: CardModel) {
  const [view, setView] = useState<ProposalView>(
    initial ? viewOf({ ok: true, card: initial }) : { phase: "loading" },
  );
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const read = () => api.load(id).catch(() => null);

  useEffect(() => {
    if (initial) return;
    let live = true;
    void api
      .load(id)
      .catch(() => null)
      .then((r) => live && setView(viewOf(r)));
    return () => {
      live = false;
    };
  }, [api, id, initial]);

  const settle = async (reply: Reply) => {
    if (!reply.ok) {
      return setView((v) =>
        v.phase === "ready" ? { ...v, error: reply.error } : v,
      );
    }
    const { result } = reply;
    const r = await read();
    if (r?.ok) {
      return setView(
        viewOf(
          r,
          result === "changed" || result === "saved" ? result : undefined,
        ),
      );
    }
    setView((v) =>
      v.phase !== "ready"
        ? v
        : result === "done" || result === "rejected"
          ? { ...v, mode: "view", applied: result, error: undefined }
          : { ...v, error: internal },
    );
  };

  const run = async (call: () => Promise<Reply>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await settle(
        await call().catch((): Reply => ({ ok: false, error: internal })),
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const card = view.phase === "ready" ? view.card : null;
  return {
    view,
    busy,
    retry: async () => setView(viewOf(await read())),
    setMode: (mode: Mode) =>
      setView((v) =>
        v.phase === "ready" ? { ...v, mode, error: undefined } : v,
      ),
    approve: () => card && run(() => api.approve(id, card.revision)),
    saveEdit: (input: Record<string, Prim>) =>
      card && run(() => api.edit(id, card.revision, input)),
    reject: (note: string) => card && run(() => api.reject(id, note)),
  };
}
