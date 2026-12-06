"use client";

import { create } from "zustand";

type AiChatStore = {
  isOpen: boolean;
  open: () => void;
  close: () => void;
};

export const useAiChatStore = create<AiChatStore>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));
