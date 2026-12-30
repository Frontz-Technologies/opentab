// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({
  draft: vi.fn(),
  publish: vi.fn(),
  creditDraft: vi.fn(),
  creditPublish: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: h.refresh }),
}));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createSaleDraft: h.draft,
  createAndPublishSale: h.publish,
  createCreditDraft: h.creditDraft,
  createAndPublishCredit: h.creditPublish,
}));

import { useSaleSubmit } from "@/app/(app)/invoices/new/use-sale-submit";

const values = { contactId: "c" } as never;

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSaleSubmit", () => {
  it("opens the draft invoice after a successful draft save", async () => {
    h.draft.mockResolvedValue({ ok: true, id: "inv1" });
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(false, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/invoices/inv1"),
      { timeout: 1000 },
    );

    expect(h.draft).toHaveBeenCalledWith(values);
    expect(result.current.outcome).toBeNull();
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("opens the invoice after a successful publish save", async () => {
    h.publish.mockResolvedValue({ ok: true, id: "inv2" });
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/invoices/inv2"),
      { timeout: 1000 },
    );

    expect(h.publish).toHaveBeenCalledWith(values);
  });

  it("keeps firstContentKept as the outcome instead of navigating", async () => {
    const kept = { ok: true, id: "inv3", firstContentKept: true };
    h.publish.mockResolvedValue(kept);
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });

    expect(h.push).not.toHaveBeenCalled();
  });

  it("keeps a refusal as the outcome", async () => {
    const refusal = { ok: false, key: "exemptionReason", line: 2 };
    h.draft.mockResolvedValue(refusal);
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(false, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(refusal), {
      timeout: 1000,
    });

    expect(h.push).not.toHaveBeenCalled();
  });

  it("reports a lost answer", async () => {
    h.draft.mockRejectedValue(new Error("lost"));
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(false, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toBe("lost"), {
      timeout: 1000,
    });

    expect(h.push).not.toHaveBeenCalled();
  });

  it("is pending during the call and clears the outcome before a new save", async () => {
    let resolveDraft: (value: { ok: false; key: string }) => void = () => {};
    h.draft.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDraft = resolve;
        }),
    );
    const { result } = renderHook(() => useSaleSubmit());

    act(() => {
      result.current.save(false, values);
    });
    await vi.waitFor(() => expect(result.current.pending).toBe(true), {
      timeout: 1000,
    });

    await act(async () => {
      resolveDraft({ ok: false, key: "first" });
    });
    await vi.waitFor(
      () => expect(result.current.outcome).toEqual({ ok: false, key: "first" }),
      { timeout: 1000 },
    );

    await act(async () => {
      result.current.save(false, values);
    });
    expect(result.current.outcome).toBeNull();

    await act(async () => {
      resolveDraft({ ok: false, key: "second" });
    });
    await vi.waitFor(
      () =>
        expect(result.current.outcome).toEqual({ ok: false, key: "second" }),
      { timeout: 1000 },
    );
  });

  it("publishes a credit note through the credit action and opens it", async () => {
    h.creditPublish.mockResolvedValue({ ok: true, id: "cn1" });
    const { result } = renderHook(() => useSaleSubmit("credit_note"));

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/credit-notes/cn1"),
      { timeout: 1000 },
    );

    expect(h.creditPublish).toHaveBeenCalledWith(values);
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("saves a credit draft through the credit action", async () => {
    h.creditDraft.mockResolvedValue({ ok: true, id: "cn2" });
    const { result } = renderHook(() => useSaleSubmit("credit_note"));

    await act(async () => {
      result.current.save(false, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/credit-notes/cn2"),
      { timeout: 1000 },
    );

    expect(h.creditDraft).toHaveBeenCalledWith(values);
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("refreshes the page when the server refuses over the credit cap", async () => {
    const refusal = { ok: false, key: "overCredit", amount: "62.00" };
    h.creditPublish.mockResolvedValue(refusal);
    const { result } = renderHook(() => useSaleSubmit("credit_note"));

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1), {
      timeout: 1000,
    });

    expect(result.current.outcome).toEqual(refusal);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("opens the invoice when the same content is resent after a kept answer", async () => {
    const kept = { ok: true, id: "inv9", firstContentKept: true };
    h.publish.mockResolvedValue(kept);
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });
    expect(h.push).not.toHaveBeenCalled();

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/invoices/inv9"),
      { timeout: 1000 },
    );
  });

  it("opens the credit note when the same content is resent after a kept answer", async () => {
    const kept = { ok: true, id: "cn9", firstContentKept: true };
    h.creditPublish.mockResolvedValue(kept);
    const { result } = renderHook(() => useSaleSubmit("credit_note"));

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });
    expect(h.push).not.toHaveBeenCalled();

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/credit-notes/cn9"),
      { timeout: 1000 },
    );
  });

  it("keeps the notice when the resent content differs, for an invoice", async () => {
    const kept = { ok: true, id: "inv9", firstContentKept: true };
    let calls = 0;
    h.publish.mockImplementation(async () => {
      calls += 1;
      return kept;
    });
    const { result } = renderHook(() => useSaleSubmit());

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });

    await act(async () => {
      result.current.save(true, { contactId: "other" } as never);
    });
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 1000 });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });
    expect(h.push).not.toHaveBeenCalled();
  });

  it("keeps the notice when the resent content differs, for a credit note", async () => {
    const kept = { ok: true, id: "cn9", firstContentKept: true };
    let calls = 0;
    h.creditPublish.mockImplementation(async () => {
      calls += 1;
      return kept;
    });
    const { result } = renderHook(() => useSaleSubmit("credit_note"));

    await act(async () => {
      result.current.save(true, values);
    });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });

    await act(async () => {
      result.current.save(true, { contactId: "other" } as never);
    });
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 1000 });
    await vi.waitFor(() => expect(result.current.outcome).toEqual(kept), {
      timeout: 1000,
    });
    expect(h.push).not.toHaveBeenCalled();
  });
});
