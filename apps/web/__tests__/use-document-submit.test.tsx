// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useDocumentSubmit,
  type SavedDocument,
  type Stop,
} from "@/components/documents/use-document-submit";

const { push, refresh } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const saved: SavedDocument = { ok: true, data: { id: "b1" } };

/** The hook and one save of it. */
async function saveWith({
  answer = saved,
  check,
  handled,
}: {
  answer?: SavedDocument;
  check?: () => Stop | Promise<Stop>;
  handled?: () => Stop;
} = {}) {
  const send = vi.fn(async () => answer);
  const { result } = renderHook(() => useDocumentSubmit("/expenses", handled));
  await act(async () => result.current.save({ total: 1 }, send, check));
  return { send, result };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useDocumentSubmit", () => {
  it("shows what the check refuses and calls nothing", async () => {
    const stop = { key: "statedTotal", field: "totalAsPrinted" };
    const { send, result } = await saveWith({ check: () => stop });

    expect(send).not.toHaveBeenCalled();
    expect(result.current.outcome).toEqual({ refused: stop });
  });

  it("stays quiet when the form shows the answer of the check itself", async () => {
    const { send, result } = await saveWith({
      check: async () => true as const,
    });

    expect(send).not.toHaveBeenCalled();
    expect(result.current.outcome).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("opens the saved document after a check that passes", async () => {
    const { send } = await saveWith({ check: () => undefined });

    expect(send).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/expenses/b1");
  });

  it("reports a lost answer of the check", async () => {
    const { send, result } = await saveWith({
      check: async () => {
        throw new Error("offline");
      },
    });

    expect(send).not.toHaveBeenCalled();
    expect(result.current.outcome).toBe("lost");
  });

  it("leaves an answer to `handled`", async () => {
    const { result } = await saveWith({ handled: () => true });

    expect(push).not.toHaveBeenCalled();
    expect(result.current.outcome).toBeNull();
  });

  it("shows the error `handled` reads from an answer", async () => {
    const { result } = await saveWith({
      handled: () => ({ key: "refused" }),
    });

    expect(push).not.toHaveBeenCalled();
    expect(result.current.outcome).toEqual({ refused: { key: "refused" } });
  });

  it("never passes an answer without an id as saved", async () => {
    const { result } = await saveWith({ answer: { ok: true, data: {} } });

    expect(push).not.toHaveBeenCalled();
    expect(result.current.outcome).toEqual({ refused: { key: "generic" } });
  });

  it("refreshes the page over the credit cap of an expense too", async () => {
    await saveWith({ check: () => ({ key: "overCreditExpense" }) });

    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
