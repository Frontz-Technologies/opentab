"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CardModel,
  ErrorView,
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
      /** Set when the answer was taken but the card could not be read again. */
      applied?: "done" | "rejected";
      notice?: "changed" | "saved";
      error?: ErrorView;
    };

/**
 * The state of one proposal card. The row is the one source: after every
 * answer the card is read again, so it shows what is stored. A second click
 * while a call runs is ignored (a ref, so two clicks in one tick count once).
 */
export function useProposal(id: string, api: ProposalApi, initial?: CardModel) {
  const [view, setView] = useState<ProposalView>(
    initial
      ? { phase: "ready", card: initial, mode: "view" }
      : { phase: "loading" },
  );
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const load = useCallback(async () => {
    const r = await api.load(id).catch(() => null);
    setView(
      r?.ok
        ? { phase: "ready", card: r.card, mode: "view" }
        : {
            phase: "error",
            error: r?.ok === false ? r.error : { code: "internal" },
          },
    );
  }, [api, id]);

  useEffect(() => {
    if (!initial) void load();
  }, [initial, load]);

  const settle = async (reply: Reply) => {
    if (!reply.ok) {
      setView((v) => (v.phase === "ready" ? { ...v, error: reply.error } : v));
      return;
    }
    const r = await api.load(id).catch(() => null);
    const { result } = reply;
    if (r?.ok) {
      setView({
        phase: "ready",
        card: r.card,
        mode: "view",
        notice: result === "changed" || result === "saved" ? result : undefined,
      });
    } else {
      setView((v) =>
        v.phase !== "ready"
          ? v
          : result === "done" || result === "rejected"
            ? { ...v, mode: "view", applied: result, error: undefined }
            : { ...v, error: { code: "internal" } },
      );
    }
  };

  const run = async (call: () => Promise<Reply>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await settle(
        await call().catch((): Reply => ({
          ok: false,
          error: { code: "internal" },
        })),
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const ready = view.phase === "ready" ? view : null;
  const mode = (m: Mode) =>
    setView((v) =>
      v.phase === "ready" ? { ...v, mode: m, error: undefined } : v,
    );

  return {
    view,
    busy,
    retry: load,
    setMode: mode,
    approve: () => ready && run(() => api.approve(id, ready.card.revision)),
    saveEdit: (input: Record<string, Prim>) =>
      ready && run(() => api.edit(id, ready.card.revision, input)),
    reject: (note: string) => ready && run(() => api.reject(id, note)),
  };
}
