// @vitest-environment jsdom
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
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ApprovalsList } from "../app/(app)/approvals/approvals-list";
import { groupByApp } from "../app/(app)/approvals/groups";
import type { ProposalApi } from "../components/ai/use-proposal";
import type { CardModel, Reply } from "../components/ai/proposal-model";

vi.mock("@/app/(app)/proposals/actions", () => ({
  approveProposal: vi.fn(),
  editProposalFields: vi.fn(),
  getProposalCard: vi.fn(),
  rejectProposalCard: vi.fn(),
}));

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";
const APP_A = "https://a.example.test/client.json";
const APP_B = "https://b.example.test/client.json";

const card = (id: string, over: Partial<CardModel> = {}): CardModel => ({
  id,
  revision: 1,
  status: "pending",
  entity: "contact",
  operation: "update",
  record: { state: "found", name: "Example Ltd", href: "/contacts/c1" },
  diff: { city: { before: "Athens", after: "Patras" } },
  fields: { id, city: "Patras" },
  source: {
    kind: "app",
    host: "a.example.test",
    verified: true,
    name: "Notes",
  },
  note: null,
  failed: false,
  tooLarge: false,
  ...over,
});

const ok = (result: Extract<Reply, { ok: true }>["result"]): Reply => ({
  ok: true,
  result,
});

/** The api the cards use: a card is what the last answer left, as the server would give it. */
function makeApi(over: Partial<ProposalApi> = {}) {
  const loaded = new Map<string, CardModel>();
  const api = {
    load: vi.fn(async (id: string) => ({
      ok: true as const,
      card: loaded.get(id) ?? card(id, { status: "done" }),
    })),
    approve: vi.fn(async () => ok("done")),
    edit: vi.fn(async () => ok("saved")),
    reject: vi.fn(async () => ok("rejected")),
    ...over,
  } satisfies ProposalApi;
  return { api, loaded };
}

const ALL = groupByApp(
  [
    { id: ID1, clientId: APP_A },
    { id: ID2, clientId: APP_A },
    { id: ID3, clientId: APP_B },
  ],
  new Map([
    [ID1, card(ID1)],
    [ID2, card(ID2)],
    [
      ID3,
      card(ID3, {
        source: {
          kind: "app",
          host: "b.example.test",
          verified: true,
          name: "Other",
        },
      }),
    ],
  ]),
  null,
);

const tree = (
  props: Partial<React.ComponentProps<typeof ApprovalsList>>,
  api: ProposalApi,
) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <NumberFormatProvider value="eu">
      <ApprovalsList
        groups={ALL}
        dateFormat="DD/MM/YYYY"
        onDisconnect={async () => ({ ok: true })}
        api={api}
        {...props}
      />
    </NumberFormatProvider>
  </NextIntlClientProvider>
);

function show(
  props: Partial<React.ComponentProps<typeof ApprovalsList>> = {},
  api: ProposalApi = makeApi().api,
) {
  const view = render(tree(props, api));
  return {
    ...view,
    // What Next does after an action: the same page again, from the server.
    again: (next: Partial<React.ComponentProps<typeof ApprovalsList>>) =>
      view.rerender(tree({ ...props, ...next }, api)),
  };
}

const arm = () => act(() => void vi.advanceTimersByTime(1000));
const approveButtons = () => screen.getAllByRole("button", { name: "Approve" });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
Element.prototype.scrollIntoView = () => {};

describe("the approvals list", () => {
  it("shows nothing but a plain sentence when nothing is open", () => {
    show({ groups: [] });
    expect(screen.getByText("Nothing waits for your approval.")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("groups cards by app, the host whole first and the name second, with Disconnect beside each", () => {
    show();
    const sections = screen
      .getAllByRole("button", { name: "Disconnect this app" })
      .map((b) => b.closest("section")!);
    expect(sections).toHaveLength(2);
    const first = within(sections[0]);
    const head = first
      .getAllByText(/a\.example\.test|Notes/)[0]
      .closest("div")!;
    expect(head.textContent).toMatch(/^a\.example\.test.*Notes/);
    expect(first.getAllByRole("group")).toHaveLength(2);
    expect(within(sections[1]).getAllByRole("group")).toHaveLength(1);
  });

  it("puts the asked-for suggestion and its app first", () => {
    const g = groupByApp(
      [
        { id: ID1, clientId: APP_A },
        { id: ID2, clientId: APP_A },
        { id: ID3, clientId: APP_B },
      ],
      new Map([ID1, ID2, ID3].map((i) => [i, card(i)] as const)),
      ID3,
    );
    expect(g.map((x) => x.clientId)).toEqual([APP_B, APP_A]);
    const h = groupByApp(
      [
        { id: ID1, clientId: APP_A },
        { id: ID2, clientId: APP_A },
      ],
      new Map([ID1, ID2].map((i) => [i, card(i)] as const)),
      ID2,
    );
    expect(h[0].cards.map((c) => c.id)).toEqual([ID2, ID1]);
  });

  it("approves and rejects from the page", async () => {
    const { api, loaded } = makeApi();
    loaded.set(ID2, card(ID2, { status: "rejected" }));
    show({}, api);
    arm();
    fireEvent.click(approveButtons()[0]);
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(ID1, 1));
    const second = screen.getAllByRole("group", { name: /Change contact/ })[1];
    expect(within(second).getByRole("button", { name: "Edit" })).toBeTruthy();
    fireEvent.click(within(second).getByRole("button", { name: "Reject" }));
    fireEvent.click(
      within(second).getByRole("button", { name: "Reject change" }),
    );
    await waitFor(() => expect(api.reject).toHaveBeenCalledWith(ID2, ""));
    expect(await within(second).findByText(/You rejected/)).toBeTruthy();
  });

  it.each(["done", "expired", "rejected", "withdrawn"] as const)(
    "a %s suggestion asked for by id shows its state and no button",
    (status) => {
      show({ groups: [], requested: card(ID1, { status }) });
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    },
  );

  it("an unknown id says so and shows no button", () => {
    show({ groups: [], requested: null });
    expect(screen.getByText("This suggestion does not exist.")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("two fast clicks", () => {
  it("approve one card once, and the decided card stays where it is", async () => {
    const { api, loaded } = makeApi();
    loaded.set(ID1, card(ID1, { status: "done" }));
    show({}, api);
    arm();
    const before = approveButtons();
    const b = before[0];
    act(() => {
      b.click();
      b.click();
    });
    await waitFor(() => expect(api.load).toHaveBeenCalled());
    expect(api.approve).toHaveBeenCalledTimes(1);
    await screen.findByText("Approved and saved.");
    // The next card's Approve is the same element, under the same finger.
    const after = approveButtons();
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(before[1]);
    expect(
      screen.getAllByRole("group", { name: /Change contact/ })[0],
    ).toBeTruthy();
  });

  it("never approve a new revision the user has not seen", async () => {
    const { api, loaded } = makeApi({
      approve: vi.fn(async () => ok("changed")),
    });
    loaded.set(ID1, card(ID1, { revision: 2 }));
    show({}, api);
    arm();
    const b = approveButtons()[0];
    act(() => b.click());
    await waitFor(() => expect(api.load).toHaveBeenCalled());
    // Straight away, before the pause is over: Approve is off.
    await act(async () => {});
    fireEvent.click(approveButtons()[0]);
    expect(api.approve).toHaveBeenCalledTimes(1);
    expect(api.approve).toHaveBeenCalledWith(ID1, 1);
  });
});

describe("the page sent again by Next", () => {
  it("keeps every card where it is after an approve", async () => {
    const { api } = makeApi();
    const view = show({}, api);
    arm();
    const before = approveButtons();
    fireEvent.click(before[0]);
    await screen.findByText("Approved and saved.");
    // The server no longer lists the approved card.
    view.again({
      groups: groupByApp(
        [
          { id: ID2, clientId: APP_A },
          { id: ID3, clientId: APP_B },
        ],
        new Map([
          [ID2, card(ID2)],
          [ID3, card(ID3)],
        ]),
        null,
      ),
    });
    expect(
      screen.getAllByRole("group", { name: /Change contact/ }),
    ).toHaveLength(3);
    expect(approveButtons()[0]).toBe(before[1]);
  });

  it("keeps every card where it is after a disconnect", async () => {
    const view = show();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Disconnect this app" })[0],
    );
    await screen.findByText(
      "App disconnected. Its open suggestions were withdrawn.",
    );
    const other = approveButtons();
    view.again({ groups: ALL.slice(1) });
    expect(screen.getAllByRole("group", { hidden: true })).toHaveLength(3);
    expect(approveButtons()[0]).toBe(other[0]);
  });

  it("describes Disconnect with the app's host", () => {
    show();
    const b = screen.getAllByRole("button", { name: "Disconnect this app" })[0];
    expect(b.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(b.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("a.example.test");
  });
});

describe("Disconnect this app", () => {
  it("disconnects that app, keeps every card in place and switches them off", async () => {
    const onDisconnect = vi.fn(async () => ({ ok: true }));
    show({ onDisconnect });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Disconnect this app" })[0],
    );
    await screen.findByText(
      "App disconnected. Its open suggestions were withdrawn.",
    );
    expect(onDisconnect).toHaveBeenCalledWith({ clientId: APP_A });
    const section = screen
      .getByText("App disconnected. Its open suggestions were withdrawn.")
      .closest("section")!;
    expect(
      within(section).getAllByRole("group", { hidden: true }),
    ).toHaveLength(2);
    expect(section.querySelector("[inert]")).not.toBeNull();
    // The other app is untouched.
    expect(approveButtons().length).toBeGreaterThan(0);
  });

  it("says so when it fails, and leaves the cards live", async () => {
    show({ onDisconnect: async () => ({ ok: false }) });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Disconnect this app" })[0],
    );
    await screen.findByText("Could not disconnect. Try again.");
    expect(document.querySelector("[inert]")).toBeNull();
  });
});
