// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

const refused = {
  ok: false,
  error: {
    code: "forbidden",
    message: "Not available in the demo account.",
    issues: [{ path: "reason", message: "demo" }],
  },
};

vi.mock("@/lib/actions/ai-threads", () => ({
  listAiThreads: vi.fn(async () => refused),
  loadAiThread: vi.fn(async () => refused),
  deleteAiThread: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { useAiThreads } from "@/hooks/use-ai-threads";

describe("the chat panel when earlier chats are refused", () => {
  it("opens with an empty list and a new chat, and does not fail", async () => {
    const { result } = renderHook(() => useAiThreads(true));
    await waitFor(() => expect(result.current.controls.ready).toBe(true));
    expect(result.current.controls.threads).toEqual([]);
    expect(result.current.controls.failed).toBe(false);
    expect(result.current.active.messages).toEqual([]);
  });

  it("marks a thread that cannot be opened, and keeps working", async () => {
    const { result } = renderHook(() => useAiThreads(true));
    await waitFor(() => expect(result.current.controls.ready).toBe(true));
    await act(() => result.current.controls.selectThread("t1"));
    expect(result.current.controls.failed).toBe(true);
    expect(result.current.controls.ready).toBe(true);
  });
});
