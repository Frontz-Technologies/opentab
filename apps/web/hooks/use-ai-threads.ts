"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UIMessage } from "ai";
import type { LoadedThread, ThreadSummary } from "@/lib/ai-threads";
import { randomUUID } from "@/lib/random-uuid";
import {
  deleteAiThread,
  listAiThreads,
  loadAiThread,
} from "@/lib/actions/ai-threads";

/** The thread, or null when it cannot be opened. */
async function openThread(id: string): Promise<LoadedThread | null> {
  try {
    const result = await loadAiThread({ id });
    return result.ok ? (result.data as LoadedThread) : null;
  } catch {
    return null;
  }
}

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
 * Thread list and active thread; a reload restores the tab's active thread.
 * Nothing is read until `enabled` (the panel was opened once).
 */
export function useAiThreads(enabled: boolean): {
  active: ActiveThread;
  controls: AiThreadControls;
} {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [active, setActive] = useState<ActiveThread>(() => ({
    id: randomUUID(),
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
      const result = await listAiThreads();
      if (result.ok) setThreads(result.data.threads);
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
        storedId ? openThread(storedId) : Promise.resolve(null),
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
    setActive({ id: randomUUID(), messages: [] });
    setFocusRequest((n) => n + 1);
  }, []);

  const selectThread = useCallback(
    async (id: string) => {
      const seq = ++latest.current;
      setFailed(false);
      // Typing waits until the picked thread has arrived.
      setReady(false);
      const thread = await openThread(id);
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
    const thread = await openThread(id);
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
