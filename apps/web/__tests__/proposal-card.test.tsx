// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ProposalCard } from "../components/ai/proposal-card";
import type { ProposalApi } from "../components/ai/use-proposal";
import type { CardModel, Reply } from "../components/ai/proposal-model";

vi.mock("@/app/(app)/proposals/actions", () => ({
  approveProposal: vi.fn(),
  editProposalFields: vi.fn(),
  getProposalCard: vi.fn(),
  rejectProposalCard: vi.fn(),
}));

const ID = "11111111-1111-4111-8111-111111111111";

const base = (over: Partial<CardModel> = {}): CardModel => ({
  id: ID,
  revision: 1,
  status: "pending",
  entity: "contact",
  operation: "update",
  record: { state: "found", name: "Example Ltd", href: "/contacts/c1" },
  diff: {
    email: { before: "old@example.test", after: "new@example.test" },
    city: { before: "Athens", after: "Patras" },
  },
  fields: { id: ID, email: "new@example.test", city: "Patras" },
  source: { kind: "assistant" },
  note: null,
  failed: false,
  tooLarge: false,
  ...over,
});

const ok = (result: Extract<Reply, { ok: true }>["result"]): Reply => ({
  ok: true,
  result,
});

function makeApi(over: Partial<ProposalApi> = {}) {
  return {
    load: vi.fn(async () => ({ ok: true as const, card: base() })),
    approve: vi.fn(async () => ok("done")),
    edit: vi.fn(async () => ok("saved")),
    reject: vi.fn(async () => ok("rejected")),
    ...over,
  } satisfies ProposalApi;
}

function show(
  props: Partial<React.ComponentProps<typeof ProposalCard>> = {},
  opts: { locale?: "en" | "el"; format?: "us" | "eu" } = {},
) {
  const api = makeApi();
  const tree = (over: Partial<React.ComponentProps<typeof ProposalCard>>) => (
    <NextIntlClientProvider
      locale={opts.locale ?? "en"}
      messages={opts.locale === "el" ? el : en}
    >
      <NumberFormatProvider value={opts.format ?? "eu"}>
        <ProposalCard
          proposalId={ID}
          initial={base()}
          api={props.api ?? api}
          {...props}
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>
  );
  const view = render(tree({}));
  return {
    api: (props.api ?? api) as ReturnType<typeof makeApi>,
    again: (over: Partial<React.ComponentProps<typeof ProposalCard>>) =>
      view.rerender(tree(over)),
    ...view,
  };
}

const approveBtn = () => screen.getByRole("button", { name: "Approve" });
/** Past the one second in which Approve stays off. */
const arm = () => act(() => void vi.advanceTimersByTime(1000));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// jsdom lacks what Radix Select asks of a browser.
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
Element.prototype.releasePointerCapture = () => {};

describe("what the card shows", () => {
  it("shows every key of the diff, old and new, with its label", () => {
    show();
    for (const label of ["Email", "City"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    for (const v of [
      "old@example.test",
      "new@example.test",
      "Athens",
      "Patras",
    ]) {
      expect(screen.getByText(v)).toBeTruthy();
    }
  });

  it("shows the words of a fixed choice in the user's language, and an unknown value as it is", () => {
    show(
      {
        initial: base({
          diff: {
            type: { before: null, after: "client" },
            classification: { before: "business", after: "alien" },
            categoryCode: { before: "S", after: "AE" },
            unitCode: { before: "KGM", after: "constructor" },
          },
        }),
      },
      { locale: "el" },
    );
    for (const v of [
      el.contacts.typeClient,
      el.contacts.classificationBusiness,
      "alien",
      el.products.categories.S,
      el.products.categories.AE,
      el.products.unitCodes.KGM,
      "constructor",
    ]) {
      expect(screen.getByText(v), v).toBeTruthy();
    }
  });

  it("shows a key without a label by its own name, never hides it", () => {
    show({
      initial: base({
        diff: { "lines.0.sku": { before: null, after: "X-1" } },
      }),
    });
    expect(screen.getByText("lines.0.sku")).toBeTruthy();
    expect(screen.getByText("X-1")).toBeTruthy();
  });

  it("names the record from the database", () => {
    show({
      initial: base({
        record: { state: "found", name: "Stored Name" },
      }),
    });
    expect(screen.getByText("Stored Name")).toBeTruthy();
  });

  it("makes invisible and right-to-left characters visible", () => {
    show({
      initial: base({
        diff: { city: { before: "a​b", after: "x‮y\u0007" } },
      }),
    });
    for (const code of ["U+200B", "U+202E", "U+0007"]) {
      expect(screen.getByText(code)).toBeTruthy();
    }
  });

  it("keeps text from a record inside a quoted value, apart from the card's words", () => {
    const fake = "Approved and saved.";
    show({ initial: base({ diff: { city: { before: fake, after: "x" } } }) });
    expect(within(screen.getByRole("status")).queryByText(fake)).toBeNull();
    const value = screen.getByText(fake);
    expect(value.closest("bdi")?.parentElement?.textContent).toBe(`“${fake}”`);
  });

  it("shows a long value in full", () => {
    const long = "w".repeat(3000);
    show({ initial: base({ diff: { notes: { before: null, after: long } } }) });
    expect(screen.getByText(long, { exact: false }).textContent).toContain(
      long,
    );
  });

  it("shows numbers and dates in the user's own format", () => {
    const initial = base({
      diff: {
        unitPrice: { before: "1234.5", after: "99" },
        dueDate: { before: "2026-03-04", after: null },
      },
    });
    const { unmount } = show({ initial });
    expect(screen.getByText("1.234,50")).toBeTruthy();
    expect(screen.getByText(/04\/03\/2026/)).toBeTruthy();
    unmount();
    show({ initial, dateFormat: "MM/DD/YYYY" }, { format: "us" });
    expect(screen.getByText("1,234.50")).toBeTruthy();
    expect(screen.getByText(/03\/04\/2026/)).toBeTruthy();
  });

  it("translates the labels", () => {
    show({}, { locale: "el" });
    expect(screen.getByText("Πόλη")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Έγκριση" })).toBeTruthy();
  });

  it("loads by id when it is given no card, with no chat around it", async () => {
    const api = makeApi();
    show({ initial: undefined, api });
    await waitFor(() => expect(screen.getByText("Example Ltd")).toBeTruthy());
    expect(api.load).toHaveBeenCalledWith(ID);
  });

  it("imports nothing from the chat", () => {
    for (const f of [
      "proposal-card",
      "proposal-reject",
      "proposal-edit",
      "proposal-fields",
      "use-proposal",
    ]) {
      const src = fs.readFileSync(
        path.resolve(
          __dirname,
          "../components/ai",
          `${f}.${f === "use-proposal" ? "ts" : "tsx"}`,
        ),
        "utf8",
      );
      expect(src).not.toMatch(
        /from "(\.\/ai-chat|\.\/ai-message|@\/hooks\/use-ai)/,
      );
    }
  });
});

describe("approving", () => {
  it("does not focus Approve first, and Tab reaches Edit and Reject before it", async () => {
    show();
    arm();
    expect(document.activeElement).not.toBe(approveBtn());
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("link"));
    await userEvent.tab();
    expect(document.activeElement).toBe(editBtn());
    await userEvent.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Reject" }),
    );
  });

  it("keeps Approve off for one second, and again after the content changes", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ok("changed")),
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({
          revision: 2,
          diff: { city: { before: "Athens", after: "Sparta" } },
        }),
      })),
    });
    show({ api });
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(approveBtn());
    await waitFor(() => expect(screen.getByText("Sparta")).toBeTruthy());
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {});
    arm();
    await waitFor(() =>
      expect((approveBtn() as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(approveBtn());
    await waitFor(() => expect(api.approve).toHaveBeenLastCalledWith(ID, 2));
  });

  it("approves once on a double click", async () => {
    const api = makeApi();
    show({ api });
    arm();
    const b = approveBtn();
    // Both clicks land before React shows the busy state.
    act(() => {
      b.click();
      b.click();
    });
    await waitFor(() => expect(api.load).toHaveBeenCalled());
    expect(api.approve).toHaveBeenCalledTimes(1);
  });

  it("ignores a held Enter on Approve", () => {
    show();
    arm();
    expect(
      fireEvent.keyDown(approveBtn(), { key: "Enter", repeat: true }),
    ).toBe(false);
  });

  it("shows what was saved after Approve and stays in place", async () => {
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({ status: "done" }),
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    const status = await screen.findByText("Approved and saved.");
    expect(screen.getByText("Patras")).toBeTruthy();
    expect(screen.getByRole("group")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(status.closest("[role=status]")),
    );
  });

  it("a saved change whose reload fails never looks failed", async () => {
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: false as const,
        error: { code: "internal" },
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    await screen.findByText("Approved and saved.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a done change with a failed follow-up says saved, not failed", () => {
    show({ initial: base({ status: "done", failed: true }) });
    expect(screen.getByRole("status").textContent).toContain(
      "Approved and saved.",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "A follow-up step failed.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks again with the new values after the change moved", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ok("changed")),
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({
          revision: 2,
          diff: { city: { before: "Athens", after: "Sparta" } },
        }),
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    expect(await screen.findByText(/changed since you looked/)).toBeTruthy();
    expect(screen.getByText("Sparta")).toBeTruthy();
    expect(screen.queryByText("Patras")).toBeNull();
    await act(async () => {});
    arm();
    await waitFor(() =>
      expect((approveBtn() as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

describe("a lost answer", () => {
  const lost = () => vi.fn(async () => Promise.reject(new Error("network")));

  it("reads the row again and shows its real state", async () => {
    const api = makeApi({
      approve: lost(),
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({ status: "done" }),
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    await screen.findByText("Approved and saved.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the change is still open when the row is still open", async () => {
    show({ api: makeApi({ approve: lost() }) });
    arm();
    fireEvent.click(approveBtn());
    await screen.findByText(/still waiting for your decision/);
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
  });

  it("asks for a reload when the row cannot be read either, never claiming nothing was saved", async () => {
    const api = makeApi({
      approve: lost(),
      load: vi.fn(async () => Promise.reject(new Error("network"))),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "We could not confirm this. Reload the page.",
    );
    expect(document.body.textContent).not.toMatch(/Nothing was saved/);
  });

  it("asks for a reload when a changed answer cannot be reloaded", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ok("changed")),
      load: vi.fn(async () => ({
        ok: false as const,
        error: { code: "internal" },
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Reload/);
  });

  it("keeps Approve off again when the working message goes away", async () => {
    let answer: (r: Reply) => void = () => {};
    const api = makeApi({
      approve: vi.fn(() => new Promise<Reply>((r) => (answer = r))),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    await act(async () => void vi.advanceTimersByTime(10_000));
    await act(async () => answer(ok("reload")));
    await screen.findByRole("group");
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it("says it is still working when an answer takes over ten seconds", async () => {
    show({
      api: makeApi({ approve: vi.fn(() => new Promise<Reply>(() => {})) }),
    });
    arm();
    fireEvent.click(approveBtn());
    expect(screen.queryByText("Still working…")).toBeNull();
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("status").textContent).toBe("Still working…");
  });
});

describe("one card per proposal", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";

  it("starts clean when it is shown for another proposal", async () => {
    const api = makeApi({
      approve: vi.fn(() => new Promise<Reply>(() => {})),
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({
          id: OTHER,
          diff: { city: { before: "Athens", after: "Corfu" } },
        }),
      })),
    });
    const { again } = show({ api });
    arm();
    fireEvent.click(approveBtn());
    expect(api.approve).toHaveBeenCalledTimes(1);
    again({ proposalId: OTHER, initial: undefined });
    expect(await screen.findByText("Corfu")).toBeTruthy();
    expect(screen.queryByText("Patras")).toBeNull();
    await act(async () => {});
    arm();
    await waitFor(() =>
      expect((approveBtn() as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("says Now and New while open, Before and After once decided", () => {
    const { unmount } = show();
    expect(screen.getAllByText("Now").length).toBe(2);
    expect(screen.queryByText("Before")).toBeNull();
    unmount();
    show({ initial: base({ status: "done" }) });
    expect(screen.getAllByText("Before").length).toBe(2);
    expect(screen.getAllByText("After").length).toBe(2);
    expect(screen.queryByText("Now")).toBeNull();
  });
});

describe("the record and the values as stored", () => {
  it("links the name to the record and never cuts it", () => {
    const long = `Example ${"Long ".repeat(80)}Ltd`;
    show({
      initial: base({
        record: { state: "found", name: long, href: "/contacts/abc" },
      }),
    });
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("/contacts/abc");
    expect(link.textContent).toContain(long);
    expect(link.querySelector(".truncate, .line-clamp-1")).toBeNull();
  });

  it("makes every hidden kind of character visible", () => {
    const hidden = [
      "\u00A0",
      "\u3000",
      "\u2800",
      "\u3164",
      "\u034F",
      "\u200B",
      "\u202E",
    ];
    show({
      initial: base({
        diff: {
          note: { before: null, after: hidden.map((c) => `a${c}b`).join("|") },
        },
      }),
    });
    for (const c of hidden) {
      const code = c
        .codePointAt(0)!
        .toString(16)
        .toUpperCase()
        .padStart(4, "0");
      expect(screen.getByText(`U+${code}`), code).toBeTruthy();
    }
  });

  it("keeps line breaks and runs of spaces of a value", () => {
    show({
      initial: base({
        diff: { notes: { before: null, after: "one\n\ntwo  three" } },
      }),
    });
    const value = screen.getByText(/one/).closest("span.rounded");
    expect(value?.className).toContain("whitespace-pre-wrap");
  });

  it("says plainly when the name of a kind of record cannot be shown", () => {
    show({ initial: base({ record: { state: "unread" } }) });
    arm();
    expect(screen.getByText(/name of this kind of record/)).toBeTruthy();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("what each side says", () => {
  it("puts the old value under Now and the new one under New", () => {
    show();
    const row = screen.getByText("Email").closest("div")!;
    const sides = within(row)
      .getAllByText(/^(Now|New)$/)
      .map((l) => l.parentElement!);
    expect(sides[0].textContent).toContain("old@example.test");
    expect(sides[0].textContent).not.toContain("new@example.test");
    expect(sides[1].textContent).toContain("new@example.test");
  });

  it("names a create and an update differently", () => {
    const { unmount } = show({ initial: base({ operation: "create" }) });
    expect(screen.getByText("Create contact")).toBeTruthy();
    unmount();
    show();
    expect(screen.getByText("Change contact")).toBeTruthy();
  });

  it("never cuts a value or a name with the stylesheet", () => {
    const { container } = show({
      initial: base({
        diff: { notes: { before: null, after: "long ".repeat(200) } },
      }),
    });
    expect(
      container.querySelector(
        "[class*=truncate],[class*=line-clamp],[class*=text-ellipsis],[class*=overflow-hidden]",
      ),
    ).toBeNull();
  });
});

describe("who proposed it, notes and formats", () => {
  it("says the assistant proposed it", () => {
    show();
    expect(screen.getByText("Proposed by the assistant")).toBeTruthy();
  });

  it("shows the host first and the name the app chose second, so it cannot pass as the assistant", () => {
    show({
      initial: base({
        source: {
          kind: "app",
          host: "apps.example.test",
          verified: true,
          name: "OpenTab Assistant",
        },
      }),
    });
    const line = screen.getByText(/Proposed by/).textContent!;
    expect(line.indexOf("apps.example.test")).toBeGreaterThan(-1);
    expect(line.indexOf("apps.example.test")).toBeLessThan(
      line.indexOf("OpenTab Assistant"),
    );
    expect(line).toContain("calls itself");
    expect(screen.queryByText("Proposed by the assistant")).toBeNull();
  });

  it.each([
    "www.evil.com",
    "xn--80ak6aa92e.com",
    `trusted.com.${"a".repeat(70)}.evil.com`,
  ])("shows the host %s whole, never cut", (host) => {
    show({
      initial: base({
        source: { kind: "app", host, verified: true, name: "Acme" },
      }),
    });
    expect(screen.getByText(/Proposed by/).textContent).toContain(`“${host}”`);
    expect(screen.queryByText(/not verified/i)).toBeNull();
  });

  it("says an app is not verified when its id is no address", () => {
    show({
      initial: base({
        source: {
          kind: "app",
          host: "client-1",
          verified: false,
          name: "Acme",
        },
      }),
    });
    expect(screen.getByText(/Proposed by/).textContent).toMatch(
      /not verified/i,
    );
  });

  it("shows a host with no name by the host alone", () => {
    show({
      initial: base({
        source: {
          kind: "app",
          host: "apps.example.test",
          verified: true,
          name: null,
        },
      }),
    });
    const line = screen.getByText(/Proposed by/).textContent!;
    expect(line).toContain("apps.example.test");
    expect(line).not.toContain("calls itself");
  });

  it("names the app that proposed it, in the frame of a value", () => {
    show({
      initial: base({
        source: {
          kind: "app",
          verified: true,
          host: "apps.example.test",
          name: "Acme\u200BSync",
        },
      }),
    });
    expect(screen.getByText(/Proposed by/).textContent).toContain("Acme");
    expect(screen.queryByText("Proposed by the assistant")).toBeNull();
    expect(screen.getByText("U+200B")).toBeTruthy();
  });

  it("says a connected app when the app has no name", () => {
    show({
      initial: base({
        source: { kind: "app", host: null, verified: false, name: null },
      }),
    });
    expect(screen.getByText("Proposed by a connected app")).toBeTruthy();
  });

  it("speaks of the app, not the assistant, in the note field and a withdrawal", () => {
    const { unmount } = show({
      initial: base({
        source: {
          kind: "app",
          host: "apps.example.test",
          verified: true,
          name: "Acme",
        },
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(screen.getByLabelText("Note for the app (optional)")).toBeTruthy();
    unmount();
    show({
      initial: base({
        status: "withdrawn",
        source: {
          kind: "app",
          host: "apps.example.test",
          verified: true,
          name: "Acme",
        },
      }),
    });
    expect(screen.getByRole("status").textContent).toBe(
      "This change was withdrawn. Nothing was saved.",
    );
  });

  it("shows the note of a rejection in the frame of a value", () => {
    show({
      initial: base({ status: "rejected", note: "Wrong\u200B contact" }),
    });
    expect(screen.getByText(/Your note/)).toBeTruthy();
    expect(screen.getByText("U+200B")).toBeTruthy();
  });

  it("keeps Approve off when nothing would change", () => {
    show({ initial: base({ diff: {} }) });
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Nothing would change/)).toBeTruthy();
  });

  it("shows amounts and rates in the user format and only date fields as dates", () => {
    show({
      initial: base({
        diff: {
          unitPrice: { before: "1250.5", after: "1300" },
          rate: { before: "24.00", after: "13.5" },
          dueDate: { before: null, after: "2026-01-02" },
          reference: { before: null, after: "2026-01-02" },
        },
      }),
    });
    expect(screen.getByText("1.250,50")).toBeTruthy();
    expect(screen.getByText("1.300,00")).toBeTruthy();
    expect(screen.getByText("24")).toBeTruthy();
    expect(screen.getByText("13,5")).toBeTruthy();
    expect(screen.getByText("02/01/2026")).toBeTruthy();
    expect(screen.getByText("2026-01-02")).toBeTruthy();
  });
});

const editBtn = () => screen.getByRole("button", { name: "Edit" });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

describe("editing", () => {
  const priced = (v: unknown, extra: Partial<CardModel> = {}) =>
    base({
      diff: { unitPrice: { before: "10.00", after: String(v) } },
      fields: { id: ID, unitPrice: v as string, name: "Cable" },
      ...extra,
    });

  it("sends the whole input with the changed value and shows the saved notice", async () => {
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({ revision: 2 }),
      })),
    });
    show({ api });
    fireEvent.click(editBtn());
    expect(document.activeElement).toBe(screen.getByLabelText("Email"));
    expect(screen.queryByLabelText("id")).toBeNull();
    const city = screen.getByLabelText("City");
    await userEvent.clear(city);
    await userEvent.type(city, "Sparta");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        email: "new@example.test",
        city: "Sparta",
      }),
    );
    expect(await screen.findByText(/Your edit is saved/)).toBeTruthy();
  });

  it("an Enter in the form saves the edit and never approves", async () => {
    const { api } = show();
    arm();
    fireEvent.click(editBtn());
    await userEvent.type(screen.getByLabelText("Email"), "{Enter}");
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    expect(api.approve).not.toHaveBeenCalled();
  });

  it("offers no edit when the input is not flat or the change is too large", () => {
    const { unmount } = show({ initial: base({ fields: null }) });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    unmount();
    show({ initial: base({ tooLarge: true, diff: {}, fields: null }) });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it.each([
    ["eu", "1.250", 1250],
    ["eu", "60,50", 60.5],
    ["us", "1,250", 1250],
    ["us", "60.50", 60.5],
  ] as const)(
    "reads an amount typed in the %s format: %s is %s",
    async (format, typed, value) => {
      const api = makeApi();
      show(
        { initial: priced(10, { fields: { id: ID, unitPrice: 10 } }), api },
        { format },
      );
      fireEvent.click(editBtn());
      const box = screen.getByLabelText("Unit price");
      await userEvent.clear(box);
      await userEvent.type(box, typed);
      save();
      await waitFor(() =>
        expect(api.edit).toHaveBeenCalledWith(ID, 1, {
          id: ID,
          unitPrice: value,
        }),
      );
    },
  );

  it("sends an amount that came as text as text with a dot", async () => {
    const api = makeApi();
    show({ initial: priced("10.00"), api });
    fireEvent.click(editBtn());
    const box = screen.getByLabelText("Unit price");
    expect((box as HTMLInputElement).value).toBe("10,00");
    await userEvent.clear(box);
    await userEvent.type(box, "60,50");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        unitPrice: "60.50",
        name: "Cable",
      }),
    );
  });

  it("edits a note in a text area with its line breaks", async () => {
    const api = makeApi();
    show({
      initial: base({
        fields: { id: ID, notes: "one\ntwo" },
        diff: { notes: { before: null, after: "one\ntwo" } },
      }),
      api,
    });
    fireEvent.click(editBtn());
    const box = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    expect(box.value).toBe("one\ntwo");
    await userEvent.type(box, "{Enter}three");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        notes: "one\ntwo\nthree",
      }),
    );
  });

  it("edits the lines of a new invoice, and no id of it", async () => {
    const fields = {
      contactId: "c-1",
      "lines.0.productId": null,
      "lines.0.quantity": "2",
      "lines.0.taxes.0.taxType": "vat",
      "lines.0.taxes.0.rate": "24",
    };
    const api = makeApi();
    show({
      initial: base({
        entity: "invoice",
        operation: "create",
        record: { state: "none" },
        diff: { "lines.0.quantity": { before: null, after: "2.0000" } },
        fields,
      }),
      api,
    });
    expect(screen.getByText("Create a draft invoice")).toBeTruthy();
    fireEvent.click(editBtn());
    expect(screen.queryByRole("textbox", { name: /contactId|product/i })).toBe(
      null,
    );
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
    expect(screen.getByLabelText("Line 1: VAT rate")).toBeTruthy();
    const quantity = screen.getByLabelText("Line 1: Quantity");
    await userEvent.clear(quantity);
    await userEvent.type(quantity, "2,5");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        ...fields,
        "lines.0.quantity": "2.5",
      }),
    );
  });

  it("shows a unit price with the decimals that are saved, and edits it so", async () => {
    const api = makeApi();
    show({ initial: priced("0.015000"), api });
    expect(screen.getByText("0,015")).toBeTruthy();
    fireEvent.click(editBtn());
    expect(
      (screen.getByLabelText("Unit price") as HTMLInputElement).value,
    ).toBe("0,015");
  });

  it("offers no field for the VAT category, which follows the rate", () => {
    show({
      initial: base({
        fields: {
          "lines.0.taxes.0.categoryCode": "S",
          "lines.0.taxes.0.rate": "24",
        },
      }),
    });
    fireEvent.click(editBtn());
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  it("shows a draft invoice in the reader's words", () => {
    show(
      {
        initial: base({
          entity: "invoice",
          operation: "create",
          record: { state: "none" },
          diff: {
            kind: { before: null, after: "invoice" },
            status: { before: null, after: "draft" },
            taxId: { before: null, after: "999999999" },
          },
          fields: null,
        }),
      },
      { locale: "el" },
    );
    expect(screen.getByText("Τιμολόγιο")).toBeTruthy();
    expect(screen.getByText("Προσχέδιο")).toBeTruthy();
    expect(screen.getByText("ΑΦΜ")).toBeTruthy();
    expect(screen.queryByText(/προμηθευτή/)).toBeNull();
  });

  it("says a line's VAT category in the reader's words", () => {
    show(
      {
        initial: base({
          diff: {
            "lines.0.taxes": {
              before: null,
              after: "VAT 0% (AE) base 100.00 tax 0.00",
            },
          },
          fields: null,
        }),
      },
      { locale: "el" },
    );
    expect(screen.getByText(/Αντίστροφη χρέωση/)).toBeTruthy();
  });

  it("says why the books refused, in the reader's words", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: "invalid_state",
          refusal: {
            key: "periodClosed",
            start: "2026-01-01",
            end: "2026-03-31",
          },
        },
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /^01\/01\/2026 to 31\/03\/2026 is closed\./,
    );
  });

  it("keeps a yes/no field as proposed and says it cannot be changed here", async () => {
    const api = makeApi();
    show({
      initial: base({ fields: { id: ID, city: "Patras", active: true } }),
      api,
    });
    fireEvent.click(editBtn());
    expect(
      screen.getByText(/Yes\/no fields cannot be changed here/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Active")).toBeNull();
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        city: "Patras",
        active: true,
      }),
    );
  });

  it("keeps null as null until text is typed, and sends other numbers as numbers", async () => {
    const api = makeApi();
    show({
      initial: base({
        fields: { id: ID, city: null, defaultPaymentTerms: 30 },
      }),
      api,
    });
    fireEvent.click(editBtn());
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenLastCalledWith(ID, 1, {
        id: ID,
        city: null,
        defaultPaymentTerms: 30,
      }),
    );
  });

  it("leaves a value the person did not touch exactly as it came", async () => {
    const api = makeApi();
    show({
      initial: base({ fields: { id: ID, unitPrice: "10.5", city: "Athens" } }),
      api,
    });
    fireEvent.click(editBtn());
    const city = screen.getByLabelText("City");
    await userEvent.clear(city);
    await userEvent.type(city, "Patras");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        unitPrice: "10.5",
        city: "Patras",
      }),
    );
  });

  it("sends null for an emptied rate", async () => {
    const api = makeApi();
    show({ initial: base({ fields: { id: ID, rate: "24" } }), api });
    fireEvent.click(editBtn());
    await userEvent.clear(screen.getByDisplayValue("24"));
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, { id: ID, rate: null }),
    );
  });

  it("turns a null into text once something is typed", async () => {
    const api = makeApi();
    show({ initial: base({ fields: { id: ID, city: null } }), api });
    fireEvent.click(editBtn());
    await userEvent.type(screen.getByLabelText("City"), "Patras");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, { id: ID, city: "Patras" }),
    );
  });

  it("names the field the service refused", async () => {
    const api = makeApi({
      edit: vi.fn(async () => ({
        ok: false as const,
        error: { code: "invalid_input", field: "email" },
      })),
    });
    show({ api });
    fireEvent.click(editBtn());
    save();
    expect((await screen.findByRole("alert")).textContent).toContain("Email");
  });

  it("starts the one second pause again after Cancel", async () => {
    show();
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(editBtn());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {});
    arm();
    await waitFor(() =>
      expect((approveBtn() as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

describe("editing amounts, rates, notes and choices", () => {
  const typeInto = async (label: string, text: string) => {
    const box = screen.getByLabelText(label);
    await userEvent.clear(box);
    await userEvent.type(box, text);
  };

  it.each([
    ["eu", "13,5", "13.5"],
    ["eu", "0,5", "0.5"],
    ["eu", "13,125", "13.125"],
    ["eu", "1.500", "1.500"],
    ["us", "13.5", "13.5"],
    ["us", "0.5", "0.5"],
  ] as const)(
    "reads a rate typed in the %s format: %s is %s",
    async (format, typed, sent) => {
      const api = makeApi();
      show(
        {
          initial: base({
            fields: { id: ID, rate: "24.00" },
            diff: { rate: { before: "13.00", after: "24.00" } },
          }),
          api,
        },
        { format },
      );
      fireEvent.click(editBtn());
      await typeInto("VAT rate", typed);
      save();
      await waitFor(() =>
        expect(api.edit).toHaveBeenCalledWith(ID, 1, { id: ID, rate: sent }),
      );
    },
  );

  it("opens the text area for a note that is empty", () => {
    show({
      initial: base({
        fields: { id: ID, notes: null },
        diff: { notes: { before: "old", after: null } },
      }),
    });
    fireEvent.click(editBtn());
    expect(screen.getByLabelText("Notes").tagName).toBe("TEXTAREA");
  });

  it("does not send an edit that goes back to the stored values", async () => {
    const { api } = show();
    fireEvent.click(editBtn());
    await typeInto("Email", "old@example.test");
    await typeInto("City", "Athens");
    save();
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Nothing would change/,
    );
  });

  it("sends a long note whole, so the other fields still save", async () => {
    const api = makeApi();
    const notes = "x".repeat(6000);
    show({
      initial: base({
        fields: { id: ID, notes, city: "Patras" },
        diff: {
          notes: { before: null, after: notes },
          city: { before: "A", after: "Patras" },
        },
      }),
      api,
    });
    fireEvent.click(editBtn());
    const box = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(-1);
    await typeInto("City", "Sparta");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        notes,
        city: "Sparta",
      }),
    );
  });

  it("refuses a price with more than one separator group, never rewriting it", async () => {
    const { api } = show({
      initial: base({
        fields: { id: ID, unitPrice: 5 },
        diff: { unitPrice: { before: 4, after: 5 } },
      }),
    });
    fireEvent.click(editBtn());
    await typeInto("Unit price", "1.2.3");
    save();
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Unit price");
  });

  it("shows a line's unit in words, not as a code", () => {
    show({
      initial: base({
        diff: { "lines.0.unit": { before: null, after: "HUR" } },
      }),
    });
    expect(screen.getByText("Hour")).toBeTruthy();
    expect(screen.queryByText("HUR")).toBeNull();
  });

  it("edits a product's VAT category, never a tax line's", () => {
    const fields = { categoryCode: "S", "taxes.0.categoryCode": "S" };
    show({
      initial: base({
        fields: { id: ID, ...fields },
        diff: { categoryCode: { before: "E", after: "S" } },
      }),
    });
    fireEvent.click(editBtn());
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
  });

  it("compares values, not text: 13 is 13.00, so it changes nothing", async () => {
    const { api } = show({
      initial: base({
        fields: { id: ID, rate: "13.00" },
        diff: { rate: { before: "13", after: "13.00" } },
      }),
    });
    fireEvent.click(editBtn());
    await typeInto("VAT rate", "13");
    save();
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Nothing would change/,
    );
  });

  it("a field the proposal left equal to the stored value can still be changed, and set back changes nothing", async () => {
    const api = makeApi();
    show({
      initial: base({
        fields: { id: ID, displayName: "Acme", city: "Patras" },
        diff: { city: { before: "A", after: "Patras" } },
      }),
      api,
    });
    fireEvent.click(editBtn());
    await typeInto("City", "A");
    save();
    expect(api.edit).not.toHaveBeenCalled();
    await typeInto("Display name", "Acme Ltd");
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        displayName: "Acme Ltd",
        city: "A",
      }),
    );
  });

  it.each([
    ["eu", "1.000", 1000],
    ["us", "1,000", 1000],
    ["eu", "30", 30],
  ] as const)(
    "reads whole days typed in the %s format: %s is %s, never 1",
    async (format, typed, value) => {
      const api = makeApi();
      show(
        {
          initial: base({
            fields: { id: ID, defaultPaymentTerms: 15 },
            diff: { defaultPaymentTerms: { before: 7, after: 15 } },
          }),
          api,
        },
        { format },
      );
      fireEvent.click(editBtn());
      await typeInto("Payment terms (days)", typed);
      save();
      await waitFor(() =>
        expect(api.edit).toHaveBeenCalledWith(ID, 1, {
          id: ID,
          defaultPaymentTerms: value,
        }),
      );
    },
  );

  it.each(["10-20", "1e5", "12abc"])(
    "refuses %s and names the field, never rewriting it",
    async (typed) => {
      const { api } = show({
        initial: base({
          fields: { id: ID, defaultPaymentTerms: 15 },
          diff: { defaultPaymentTerms: { before: 7, after: 15 } },
        }),
      });
      fireEvent.click(editBtn());
      await typeInto("Payment terms (days)", typed);
      save();
      expect(api.edit).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toContain(
        "Payment terms (days)",
      );
    },
  );

  it("shows units and tax categories in words, and sends the stored value", async () => {
    const api = makeApi();
    show({
      initial: base({
        fields: { id: ID, unitCode: "HUR", categoryCode: "AE" },
        diff: {
          unitCode: { before: "KGM", after: "HUR" },
          categoryCode: { before: "S", after: "AE" },
        },
      }),
      api,
    });
    expect(screen.getByText("Kilogram")).toBeTruthy();
    expect(screen.getByText("Hour")).toBeTruthy();
    expect(screen.getByText("Reverse charge")).toBeTruthy();
    fireEvent.click(editBtn());
    // Base UI takes an option only after a real pointer sequence.
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Unit"));
    await user.click(await screen.findByRole("option", { name: "Day" }));
    save();
    await waitFor(() =>
      expect(api.edit).toHaveBeenCalledWith(ID, 1, {
        id: ID,
        unitCode: "DAY",
        categoryCode: "AE",
      }),
    );
  });

  it("shows the note of a rejection only on a rejected card", () => {
    for (const status of ["pending", "done", "withdrawn", "expired"] as const) {
      const { unmount } = show({
        initial: base({ status, note: "Secret reason" }),
      });
      expect(screen.queryByText(/Your note/), status).toBeNull();
      expect(screen.queryByText(/Secret reason/), status).toBeNull();
      unmount();
    }
    show({ initial: base({ status: "rejected", note: "No" }) });
    expect(screen.getByText(/Your note/)).toBeTruthy();
  });
});

describe("returning to the buttons", () => {
  it("keeps Approve off for a second again after Cancel of the reject form", async () => {
    show();
    await act(async () => {});
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {});
    arm();
    await waitFor(() =>
      expect((approveBtn() as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("keeps Approve off for a second again when an error appears above it", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ({
        ok: false as const,
        error: { code: "conflict" },
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    await screen.findByRole("alert");
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a decided card says nothing about what can still be done", () => {
  const sentence = /approv|reject|you can/i;

  it("says plainly that no values are listed", () => {
    show({ initial: base({ status: "expired", diff: {} }) });
    expect(
      screen.getByText("No values are listed for this change."),
    ).toBeTruthy();
  });

  it.each([
    ["too large", { tooLarge: true, diff: {} }],
    ["no values", { diff: {} }],
    ["a record that failed", { record: { state: "failed" as const } }],
    ["a record kind with no reader", { record: { state: "unread" as const } }],
  ])("%s", (_name, over) => {
    show({ initial: base({ status: "expired", ...over }) });
    expect(screen.getByRole("group").textContent).not.toMatch(sentence);
  });
});

describe("a note keeps its line breaks", () => {
  it("shows a line break as one, never as a code", () => {
    show({
      initial: base({
        diff: { notes: { before: null, after: "one\r\ntwo\n\nthree" } },
      }),
    });
    const value = screen.getByText(/one/).closest("span.rounded")!;
    expect(value.textContent).toBe("\u201Cone\ntwo\n\nthree\u201D");
    expect(value.textContent).not.toContain("U+000");
  });
});

describe("too large to show", () => {
  it("says so, shows no values, and offers Reject only", () => {
    show({ initial: base({ tooLarge: true, diff: {} }) });
    arm();
    expect(screen.getByText(/too large to show/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeTruthy();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
  });
});

describe("errors", () => {
  it("shows a translated text for the code, never the code or English text", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ({
        ok: false as const,
        error: { code: "invalid_input" },
      })),
    });
    show({ api }, { locale: "el" });
    arm();
    fireEvent.click(screen.getByRole("button", { name: "Έγκριση" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(el.ai.proposal.errors.invalid_input);
    expect(alert.textContent).not.toContain("invalid_input");
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it("tells the demo account why it cannot", async () => {
    const api = makeApi({
      approve: vi.fn(async () => ({
        ok: false as const,
        error: { code: "forbidden", reason: "demo" as const },
      })),
    });
    show({ api });
    arm();
    fireEvent.click(approveBtn());
    expect((await screen.findByRole("alert")).textContent).toBe(
      en.ai.proposal.errors.demo,
    );
  });

  it("falls back to a translated text for an unknown code", async () => {
    show({
      initial: undefined,
      api: makeApi({
        load: vi.fn(async () => ({
          ok: false as const,
          error: { code: "zzz" },
        })),
      }),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      en.ai.proposal.errors.internal,
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("the edit form offers the kind of contact as a choice, not as free text", () => {
    show({
      initial: base({
        diff: { type: { before: "client", after: "both" } },
        fields: { id: ID, type: "both" },
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("combobox", { name: "Type" }).textContent).toBe(
      en.contacts.typeBoth,
    );
  });

  it("a record deleted while the card is open: approve says so and goes off", async () => {
    show({
      api: makeApi({
        approve: vi.fn(async () => ({
          ok: false as const,
          error: { code: "not_found" },
        })),
        load: vi.fn(async () => ({
          ok: true as const,
          card: base({ record: { state: "failed" } }),
        })),
      }),
    });
    arm();
    fireEvent.click(approveBtn());
    expect((await screen.findByRole("alert")).textContent).toBe(
      en.ai.proposal.errors.record_gone,
    );
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("a proposal that is gone offers no retry", async () => {
    show({
      initial: undefined,
      api: makeApi({
        load: vi.fn(async () => ({
          ok: false as const,
          error: { code: "not_found" },
        })),
      }),
    });
    await screen.findByText(en.ai.proposal.errors.not_found);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps Approve off when the record is missing or could not be checked", () => {
    show({ initial: base({ record: { state: "failed" } }) });
    arm();
    expect((approveBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/no longer exists/)).toBeTruthy();
  });

  it("says the last try failed when the row holds an error", () => {
    show({ initial: base({ failed: true }) });
    expect(screen.getByText(/last attempt failed/)).toBeTruthy();
  });
});

describe("the other states", () => {
  it.each([
    ["rejected", /You rejected this change/],
    ["withdrawn", /withdrawn because you wrote a new message/],
    ["expired", /This change expired/],
  ] as const)("%s has its own text and no buttons", (status, text) => {
    show({ initial: base({ status }) });
    expect(screen.getByRole("status").textContent).toMatch(text);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stays in place when decided: the group is still the same element", async () => {
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        card: base({ status: "rejected" }),
      })),
    });
    show({ api });
    const group = screen.getByRole("group");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject change" }));
    await screen.findByText(/You rejected this change/);
    expect(screen.getByRole("group")).toBe(group);
  });
});

describe("reject", () => {
  it("rejects with a note, focusing the note first", async () => {
    const { api } = show();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    const box = screen.getByLabelText(/Note for the assistant/);
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, "Not this one");
    fireEvent.click(screen.getByRole("button", { name: "Reject change" }));
    await waitFor(() =>
      expect(api.reject).toHaveBeenCalledWith(ID, "Not this one"),
    );
  });
});

describe("a proposed bill", () => {
  const bill = (extra: CardModel["diff"] = {}) =>
    base({
      entity: "bill",
      operation: "create",
      record: { state: "none" },
      fields: null,
      diff: {
        counterpartyName: { before: null, after: "Acme" },
        currency: { before: null, after: "EUR" },
        payableTotal: { before: null, after: "62.00" },
        ...extra,
      },
    });
  const paid = {
    paidOn: { before: null, after: "2026-12-03" },
    paidTotal: { before: null, after: "62.00" },
  };

  it("says it books an expense and records no payment", () => {
    show({ initial: bill() });
    expect(screen.getByText("Book an expense")).toBeTruthy();
    expect(screen.getByText("No payment is recorded.")).toBeTruthy();
  });

  it("says the full amount is recorded as paid, on which date", () => {
    show({ initial: bill(paid) });
    expect(
      screen.getByText(
        "Approving also records the full amount, 62,00 EUR, as paid on 03/12/2026.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No payment is recorded.")).toBeNull();
  });

  it("marks what cannot be seen in the currency and amount of the payment line", () => {
    const { container } = show({
      initial: bill({
        ...paid,
        currency: { before: null, after: "E\u202ER" },
        paidTotal: { before: null, after: "6\u202E2" },
      }),
    });
    const line = [...container.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("Approving also records"),
    )!;
    expect(line.textContent).toContain("6U+202E2 EU+202ER");
    expect(line.textContent).not.toContain("\u202E");
  });

  it("says it in Greek too", () => {
    show({ initial: bill(paid) }, { locale: "el" });
    expect(screen.getByText("Καταχώριση εξόδου")).toBeTruthy();
    expect(screen.getByText(/03\/12\/2026/, { selector: "p" })).toBeTruthy();
  });

  it("labels every field of a line and the payment", () => {
    show({
      initial: bill({
        "lines.0.name": { before: null, after: "Paper" },
        "lines.0.netAmount": { before: null, after: "50.00" },
        "payments.0": { before: null, after: "2026-12-03 62.00 EUR (active)" },
        kind: { before: null, after: "bill" },
      }),
    });
    expect(screen.getByText("Line 1: Name")).toBeTruthy();
    expect(screen.getByText("Line 1: Net amount")).toBeTruthy();
    expect(screen.getByText("Payment 1")).toBeTruthy();
    expect(screen.getByText("Expense")).toBeTruthy();
    expect(screen.queryByTitle(en.ai.proposal.unlabelled)).toBeNull();
  });
});
