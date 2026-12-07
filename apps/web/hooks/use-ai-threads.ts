"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UIMessage } from "ai";
import type { ThreadSummary } from "@/lib/ai-threads";
import {
  deleteAiThread,
  listAiThreads,
  loadAiThread,
} from "@/lib/actions/ai-threads";

const ACTIVE_THREAD_KEY = "opentab.ai.thread";

export type ActiveThread = { id: string; messages: UIMessage[] };

export type AiThreadControls = {
  threads: ThreadSummary[];
  activeThreadId: string;
  /** False until the saved thread of this tab has been looked up. */
  ready: boolean;
  /** Set when a thread could not be opened or deleted. */
  failed: boolean;
  /** Counts picks of a thread; the input takes focus on each change. */
  focusRequest: number;
  startNewChat: () => void;
  selectThread: (id: string) => Promise<void>;
  removeThread: (id: string) => Promise<void>;
  /** The stored messages of a thread, or null when it cannot be read. */
  loadMessages: (id: string) => Promise<UIMessage[] | null>;
  /** Re-reads the thread list, e.g. after a reply was saved. */
  refreshThreads: () => Promise<void>;
};

/** A v4 UUID. `crypto.randomUUID` is missing on plain-http pages. */
function newThreadId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function readStoredId(): string | null {
  try {
    return window.sessionStorage.getItem(ACTIVE_THREAD_KEY);
  } catch {
    return null;
  }
}

function storeId(id: string) {
  try {
    window.sessionStorage.setItem(ACTIVE_THREAD_KEY, id);
  } catch {
    // Storage can be blocked; a reload then simply starts a new chat.
  }
}

/**
 * Thread list and the active thread of the assistant. The tab remembers its
 * active thread, so a reload restores it; a new tab starts a new chat and
 * the picker brings older ones back. Nothing is read until `enabled` (the
 * panel was opened once).
 */
export function useAiThreads(enabled: boolean): {
  active: ActiveThread;
  controls: AiThreadControls;
} {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [active, setActive] = useState<ActiveThread>(() => ({
    id: newThreadId(),
    messages: [],
  }));
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const started = useRef(false);
  // Counts thread changes the user asked for. A load that finishes after a
  // newer request (another pick, or New chat) is ignored.
  const latest = useRef(0);

  const refreshThreads = useCallback(async () => {
    try {
      setThreads(await listAiThreads());
    } catch {
      // The picker keeps the list it has.
    }
  }, []);

  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    const storedId = readStoredId();
    const seq = latest.current;
    void (async () => {
      const [, saved] = await Promise.all([
        refreshThreads(),
        storedId
          ? loadAiThread({ id: storedId }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (seq !== latest.current) return;
      if (saved) setActive({ id: saved.id, messages: saved.messages });
      setReady(true);
    })();
  }, [enabled, refreshThreads]);

  useEffect(() => {
    if (ready) storeId(active.id);
  }, [ready, active.id]);

  const startNewChat = useCallback(() => {
    latest.current++;
    setReady(true);
    setFailed(false);
    setActive({ id: newThreadId(), messages: [] });
    setFocusRequest((n) => n + 1);
  }, []);

  const selectThread = useCallback(
    async (id: string) => {
      const seq = ++latest.current;
      setFailed(false);
      // Typing waits until the picked thread has arrived.
      setReady(false);
      const thread = await loadAiThread({ id }).catch(() => null);
      if (seq !== latest.current) return;
      setReady(true);
      if (!thread) {
        setFailed(true);
        await refreshThreads();
        return;
      }
      setActive({ id: thread.id, messages: thread.messages });
      setFocusRequest((n) => n + 1);
    },
    [refreshThreads],
  );

  const removeThread = useCallback(
    async (id: string) => {
      setFailed(false);
      const seq = latest.current;
      const result = await deleteAiThread({ id }).catch(() => ({ ok: false }));
      if (!result.ok) setFailed(true);
      await refreshThreads();
      // Skip when the user picked another thread while the delete ran.
      if (result.ok && id === active.id && seq === latest.current)
        startNewChat();
    },
    [active.id, refreshThreads, startNewChat],
  );

  const loadMessages = useCallback(async (id: string) => {
    const thread = await loadAiThread({ id }).catch(() => null);
    return thread ? thread.messages : null;
  }, []);

  return {
    active,
    controls: {
      threads,
      activeThreadId: active.id,
      ready,
      failed,
      focusRequest,
      startNewChat,
      selectThread,
      removeThread,
      refreshThreads,
      loadMessages,
    },
  };
}
