// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// The two sync panels: what the person reads for each answer of the actions.

const m = vi.hoisted(() => ({
  sync: vi.fn(),
  preview: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: m.error, success: vi.fn() } }));
vi.mock("@/app/(app)/settings/integrations/mydata/sync-actions", () => ({
  syncNow: m.sync,
  rescan: vi.fn(),
  saveStartDate: vi.fn(),
  previewMarkImportedPaid: m.preview,
  confirmMarkImportedPaid: m.confirm,
}));

const { SyncControls } =
  await import("../app/(app)/settings/integrations/mydata/sync-controls");
const { MarkPaidPanel } =
  await import("../app/(app)/settings/integrations/mydata/mark-paid-panel");

const sync = en.integrations.mydata.sync;
const paid = en.integrations.mydata.markPaid;

const refused = (reason: string) => ({
  ok: false as const,
  error: {
    code: "invalid_state",
    message: "x",
    issues: [{ path: "reason", message: reason }],
  },
});
const INTERNAL = { ok: false, error: { code: "internal", message: "x" } };

const show = (panel: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {panel}
    </NextIntlClientProvider>,
  );
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SyncControls", () => {
  it.each([
    ["no_credentials", sync.refused.no_credentials],
    ["invalid_date", sync.refused.invalid_date],
    ["busy", sync.refused.busy],
    ["running", sync.refused.running],
    ["login_unreadable", sync.refused.login_unreadable],
    ["login_undecryptable", sync.refused.login_undecryptable],
    ["unavailable", sync.refused.unavailable],
  ])("words the reason %s", async (reason, text) => {
    m.sync.mockResolvedValue(refused(reason));
    show(<SyncControls startDate="2026-01-01" today="2026-07-15" />);
    press(sync.syncNow);
    await waitFor(() => expect(m.error).toHaveBeenCalledWith(text));
  });

  it.each([
    [
      "an unknown failure",
      () => Promise.resolve(INTERNAL),
      en.common.capabilityErrors.generic,
    ],
    [
      "a call that did not arrive",
      () => Promise.reject(new Error("off")),
      sync.refused.busy,
    ],
  ])("says something for %s", async (_name, answer, text) => {
    m.sync.mockImplementation(answer);
    show(<SyncControls startDate="2026-01-01" today="2026-07-15" />);
    press(sync.syncNow);
    await waitFor(() => expect(m.error).toHaveBeenCalledWith(text));
  });
});

const PREVIEW = { count: 1, total: "10.00", oldest: null, newest: null };

/**
 * A result renders while its transition is still pending, with the buttons
 * disabled: a click then does nothing. So wait until the button takes one.
 */
async function pressWhenReady(name: string | RegExp) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}

function showPaid() {
  show(<MarkPaidPanel today="2026-07-15" currency="EUR" />);
  fireEvent.change(screen.getByLabelText(paid.dateLabel), {
    target: { value: "2026-03-01" },
  });
  press(paid.preview);
}

const expectSays = async (text: string) =>
  expect((await screen.findByRole("status")).textContent).toBe(text);

describe("MarkPaidPanel", () => {
  it.each([
    ["no_credentials", paid.refused.no_credentials],
    ["invalid_date", paid.refused.invalid_date],
  ])("words the reason %s", async (reason, text) => {
    m.preview.mockResolvedValue(refused(reason));
    showPaid();
    await expectSays(text);
  });

  it.each([
    [
      "an unknown failure",
      () => Promise.resolve(INTERNAL),
      en.common.capabilityErrors.generic,
    ],
    [
      "a call that did not arrive",
      () => Promise.reject(new Error("off")),
      paid.failed,
    ],
    [
      "an empty set",
      () => Promise.resolve({ ok: true, data: { ...PREVIEW, count: 0 } }),
      paid.nothing,
    ],
  ])("says something for %s", async (_name, answer, text) => {
    m.preview.mockImplementation(answer);
    showPaid();
    await expectSays(text);
  });

  it.each([
    [{ kind: "changed", preview: PREVIEW }, paid.changed],
    [{ kind: "nothing" }, paid.nothing],
    [{ kind: "period_closed" }, paid.periodClosed],
  ])("words the outcome of a confirm: %o", async (data, text) => {
    m.preview.mockResolvedValue({ ok: true, data: PREVIEW });
    m.confirm.mockResolvedValue({ ok: true, data });
    showPaid();
    await pressWhenReady(/^Mark /);
    await pressWhenReady(paid.confirmAction);
    await expectSays(text);
  });
});
