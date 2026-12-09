"use client";

import { create } from "zustand";

type AiChatStore = {
  isOpen: boolean;
  /** Question waiting to land in the input; `n` makes a repeat of the same text a new request. */
  draft: { text: string; n: number } | null;
  open: () => void;
  /** Opens the chat with `text` in the input. Nothing is sent. */
  openWith: (text: string) => void;
  /** Called once the input has taken the draft. */
  clearDraft: () => void;
  close: () => void;
};

export const useAiChatStore = create<AiChatStore>((set) => ({
  isOpen: false,
  draft: null,
  open: () => set({ isOpen: true }),
  openWith: (text) =>
    set((s) => ({
      isOpen: true,
      draft: { text, n: (s.draft?.n ?? 0) + 1 },
    })),
  clearDraft: () => set({ draft: null }),
  close: () => set({ isOpen: false }),
}));
