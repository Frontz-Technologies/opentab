"use client";

import { useEffect, useRef, useState } from "react";
import type {
  CardModel,
  ErrorView,
  LoadReply,
  Prim,
  Reply,
} from "./proposal-model";

/** The calls a card makes; the server actions by default, a stand-in in tests. */
export type ProposalApi = {
  load: typeof import("@/app/(app)/proposals/actions").getProposalCard;
  approve: typeof import("@/app/(app)/proposals/actions").approveProposal;
  edit: typeof import("@/app/(app)/proposals/actions").editProposalFields;
  reject: typeof import("@/app/(app)/proposals/actions").rejectProposalCard;
};

export type Mode = "view" | "edit" | "reject";
type Notice = "changed" | "saved" | "stillOpen";

export type ProposalView =
  | { phase: "loading" }
  | { phase: "error"; error: ErrorView }
  | {
      phase: "ready";
      card: CardModel;
      mode: Mode;
      /** The answer was taken but the card could not be read again. */
      applied?: "done" | "rejected";
      notice?: Notice;
      error?: ErrorView;
    };

const internal: ErrorView = { code: "internal" };
const unconfirmed: ErrorView = { code: "unconfirmed" };
const SLOW_MS = 10_000;

const viewOf = (r: LoadReply | null, notice?: Notice): ProposalView =>
  r?.ok
    ? { phase: "ready", card: r.card, mode: "view", notice }
    : { phase: "error", error: r ? r.error : internal };

/**
 * The state of one card. The row is the one source: after each answer the
 * card is read again. A second call while one runs is ignored (a ref, so two
 * clicks in one tick count once).
 */
export function useProposal(id: string, api: ProposalApi, initial?: CardModel) {
  const [view, setView] = useState<ProposalView>(
    initial ? viewOf({ ok: true, card: initial }) : { phase: "loading" },
  );
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const running = useRef(false);
  const read = () => api.load(id).catch(() => null);

  useEffect(() => {
    if (initial) return;
    let live = true;
    void read().then((r) => live && setView(viewOf(r)));
    return () => {
      live = false;
    };
  }, [api, id, initial]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = (
    fn: (v: Extract<ProposalView, { phase: "ready" }>) => ProposalView,
  ) => setView((v) => (v.phase === "ready" ? fn(v) : v));

  /**
   * Shows what happened. A null reply means the call was lost: the row is
   * read again, and only when that fails too does the card say it does not
   * know. It never says that nothing was saved without knowing.
   */
  const settle = async (reply: Reply | null) => {
    if (reply && !reply.ok) {
      // "Not found" can mean the record, not the proposal: the fresh card knows.
      const now = reply.error.code === "not_found" ? await read() : null;
      if (now?.ok && now.card.record.state === "failed")
        return setView({
          phase: "ready",
          card: now.card,
          mode: "view",
          error: { code: "record_gone" },
        });
      return ready((v) => ({ ...v, error: reply.error }));
    }
    const result = reply?.result;
    const r = await read();
    if (r?.ok)
      return setView(
        viewOf(
          r,
          result === "changed" || result === "saved"
            ? result
            : !reply && r.card.status === "pending"
              ? "stillOpen"
              : undefined,
        ),
      );
    ready((v) =>
      result === "done" || result === "rejected"
        ? { ...v, mode: "view", applied: result, error: undefined }
        : { ...v, mode: "view", error: unconfirmed },
    );
  };

  const run = async (call: () => Promise<Reply>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
    try {
      await settle(await call().catch(() => null));
    } finally {
      clearTimeout(slowTimer);
      running.current = false;
      setBusy(false);
      setSlow(false);
    }
  };

  const card = view.phase === "ready" ? view.card : null;
  return {
    view,
    busy,
    slow,
    retry: async () => setView(viewOf(await read())),
    setMode: (mode: Mode) => ready((v) => ({ ...v, mode, error: undefined })),
    approve: () => card && run(() => api.approve(id, card.revision)),
    saveEdit: (input: Record<string, Prim>) =>
      card && run(() => api.edit(id, card.revision, input)),
    reject: (note: string) => card && run(() => api.reject(id, note)),
  };
}
