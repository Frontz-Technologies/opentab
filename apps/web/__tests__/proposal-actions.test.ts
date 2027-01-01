import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  runAction: vi.fn(),
  runProposal: vi.fn(),
  editProposal: vi.fn(),
}));

vi.mock("@/lib/capabilities", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runProposal: m.runProposal,
  editProposal: m.editProposal,
}));
vi.mock("@/lib/web-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runAction: m.runAction,
  contextForWeb: async () => ({ ctx: true }),
}));

import {
  approveProposal,
  editProposalFields,
  getProposalCard,
  rejectProposalCard,
} from "@/app/(app)/proposals/actions";

const ID = "11111111-1111-4111-8111-111111111111";
const CONTACT = "22222222-2222-4222-8222-222222222222";

const view = (over: Record<string, unknown> = {}) => ({
  id: ID,
  capability: "update_contact",
  status: "pending",
  revision: 1,
  diff: { city: { before: "Athens", after: "Patras" } },
  input: { id: CONTACT, city: "Patras" },
  edited: [],
  note: null,
  error: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.runAction.mockImplementation(async (name: string) =>
    name === "get_proposal"
      ? { ok: true, data: view() }
      : { ok: true, data: { id: CONTACT, name: "Stored Name" } },
  );
});

describe("approve and reject actions", () => {
  it.each([
    ["nope", 1],
    [ID, -1],
    [ID, 1.5],
  ])(
    "approve refuses bad input %s %s without calling the service",
    async (id, rev) => {
      expect(await approveProposal(id as string, rev as number)).toEqual({
        ok: false,
        error: { code: "invalid_input" },
      });
      expect(m.runProposal).not.toHaveBeenCalled();
    },
  );

  it("approve gives the user's context and the row's revision to the service", async () => {
    m.runProposal.mockResolvedValue({
      status: "done",
      data: { secret: "whole contact" },
    });
    const r = await approveProposal(ID, 3);
    expect(m.runProposal).toHaveBeenCalledWith(
      { ctx: true },
      { id: ID, revision: 3 },
    );
    expect(r).toEqual({ ok: true, result: "done" });
    expect(JSON.stringify(r)).not.toContain("whole contact");
  });

  it("maps each outcome to what the card needs", async () => {
    const cases: [object, unknown][] = [
      [
        { status: "changed", revision: 4, diff: {} },
        { ok: true, result: "changed" },
      ],
      [
        { status: "closed", state: "rejected" },
        { ok: true, result: "reload" },
      ],
      [{ status: "not_found" }, { ok: false, error: { code: "not_found" } }],
      [
        { status: "pending", id: ID, revision: 1, diff: {} },
        { ok: false, error: { code: "internal" } },
      ],
    ];
    for (const [outcome, reply] of cases) {
      m.runProposal.mockResolvedValueOnce(outcome);
      expect(await approveProposal(ID, 3)).toEqual(reply);
    }
  });

  it("an error keeps its code and the demo reason, never the English text", async () => {
    m.runProposal.mockResolvedValueOnce({
      status: "failed",
      error: {
        code: "invalid_input",
        message: "insert into proposal ($1) failed",
      },
    });
    const a = await approveProposal(ID, 1);
    expect(a).toEqual({ ok: false, error: { code: "invalid_input" } });
    m.runProposal.mockResolvedValueOnce({
      status: "failed",
      error: {
        code: "forbidden",
        message: "x",
        issues: [{ path: "reason", message: "demo" }],
      },
    });
    expect(await approveProposal(ID, 1)).toEqual({
      ok: false,
      error: { code: "forbidden", reason: "demo" },
    });
    m.runProposal.mockResolvedValueOnce({
      status: "failed",
      error: { code: "made_up", message: "x" },
    });
    expect(await approveProposal(ID, 1)).toEqual({
      ok: false,
      error: { code: "internal" },
    });
  });

  it.each([
    ["create_bill", "overCreditExpense"],
    ["create_supplier_credit", "overCreditExpense"],
    ["create_credit_note", "overCredit"],
  ])("words the refusal of %s", async (capability, key) => {
    m.runAction.mockResolvedValue({ ok: true, data: view({ capability }) });
    m.runProposal.mockResolvedValueOnce({
      status: "failed",
      error: {
        code: "invalid_state",
        message: "x",
        issues: [{ path: "reason", message: "over_credit" }],
      },
    });
    expect(await approveProposal(ID, 1)).toMatchObject({
      error: { refusal: { key } },
    });
  });

  it("a change too large to approve is an error", async () => {
    m.runProposal.mockResolvedValueOnce({ status: "too_large" });
    expect(await approveProposal(ID, 1)).toEqual({
      ok: false,
      error: { code: "output_too_large" },
    });
  });

  it("edit checks the input shape", async () => {
    for (const input of [{ a: { b: 1 } }, { a: [1] }, "x", null]) {
      expect(await editProposalFields(ID, 1, input)).toEqual({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    expect(m.editProposal).not.toHaveBeenCalled();
  });

  it("an unedited long note goes through whole next to a changed field", async () => {
    m.editProposal.mockResolvedValue({
      status: "edited",
      revision: 2,
      diff: {},
    });
    const notes = "n".repeat(6000);
    expect(
      await editProposalFields(ID, 1, { id: ID, notes, city: "Sparta" }),
    ).toMatchObject({ ok: true });
    expect(m.editProposal).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        input: { id: ID, notes, city: "Sparta" },
      }),
    );
  });

  it("edit takes 500 fields and refuses 501", async () => {
    const many = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));
    m.editProposal.mockResolvedValue({
      status: "edited",
      revision: 2,
      diff: {},
    });
    expect(await editProposalFields(ID, 1, many(500))).toMatchObject({
      ok: true,
    });
    expect(await editProposalFields(ID, 1, many(501))).toEqual({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  it("a saved edit says saved, a moved record says changed, a refusal names the field", async () => {
    m.editProposal.mockResolvedValueOnce({
      status: "edited",
      revision: 2,
      diff: {},
    });
    expect(await editProposalFields(ID, 1, { city: "x" })).toEqual({
      ok: true,
      result: "saved",
    });
    m.editProposal.mockResolvedValueOnce({
      status: "changed",
      revision: 1,
      diff: {},
    });
    expect(await editProposalFields(ID, 1, { city: "x" })).toEqual({
      ok: true,
      result: "changed",
    });
    expect(m.editProposal).toHaveBeenLastCalledWith(
      { ctx: true },
      { id: ID, revision: 1, input: { city: "x" } },
    );
    m.editProposal.mockResolvedValueOnce({
      status: "failed",
      error: {
        code: "invalid_input",
        message: "x",
        issues: [{ path: "email", message: "bad" }],
      },
    });
    expect(await editProposalFields(ID, 1, { email: "x" })).toEqual({
      ok: false,
      error: { code: "invalid_input", field: "email" },
    });
    m.editProposal.mockResolvedValueOnce({
      status: "failed",
      error: {
        code: "invalid_input",
        message: "x",
        issues: [{ path: "a b<script>", message: "bad" }],
      },
    });
    expect(await editProposalFields(ID, 1, { email: "x" })).toEqual({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  const invoice = {
    contactId: CONTACT,
    issueDate: "2026-12-01",
    lines: [
      {
        name: "Design",
        quantity: "2",
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
      },
    ],
    credits: [],
  };
  const invoiceView = () =>
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({ input: invoice, capability: "create_invoice" }),
    }));

  it("offers the lines of a record as fields named by their path", async () => {
    invoiceView();
    expect(await getProposalCard(ID)).toMatchObject({
      card: {
        fields: {
          contactId: CONTACT,
          "lines.0.quantity": "2",
          "lines.0.taxes.0.rate": "24",
        },
      },
    });
  });

  it("puts edited line fields back into the stored input", async () => {
    invoiceView();
    m.editProposal.mockResolvedValue({
      status: "edited",
      revision: 2,
      diff: {},
    });
    expect(
      await editProposalFields(ID, 1, {
        issueDate: "2026-12-02",
        "lines.0.quantity": "3",
      }),
    ).toMatchObject({ ok: true });
    const [line] = invoice.lines;
    expect(m.editProposal.mock.calls[0][1].input).toEqual({
      ...invoice,
      issueDate: "2026-12-02",
      lines: [{ ...line, quantity: "3" }],
    });
  });

  it.each(["lines.1.quantity", "lines.0.extra", "__proto__.polluted"])(
    "edit refuses the path %s, which the input does not have",
    async (path) => {
      invoiceView();
      expect(await editProposalFields(ID, 1, { [path]: "3" })).toEqual({
        ok: false,
        error: { code: "invalid_input" },
      });
      expect(m.editProposal).not.toHaveBeenCalled();
    },
  );

  it("a change that is too large is not offered for edit", async () => {
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({
        tooLarge: true,
        diff: { $tooLarge: { before: null, after: true } },
      }),
    }));
    expect(await getProposalCard(ID)).toMatchObject({ card: { fields: null } });
  });

  it("reject refuses an id that is no UUID without running anything", async () => {
    expect(await rejectProposalCard("../x", "")).toEqual({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(m.runAction).not.toHaveBeenCalled();
  });

  it("reject sends the note; a closed row reloads; a note over 500 is refused", async () => {
    m.runAction.mockResolvedValueOnce({ ok: true, data: { id: ID } });
    expect(await rejectProposalCard(ID, "no")).toEqual({
      ok: true,
      result: "rejected",
    });
    expect(m.runAction).toHaveBeenCalledWith("reject_proposal", {
      id: ID,
      note: "no",
    });
    m.runAction.mockResolvedValueOnce({
      ok: false,
      error: { code: "conflict", message: "x" },
    });
    expect(await rejectProposalCard(ID, "")).toEqual({
      ok: true,
      result: "reload",
    });
    expect(await rejectProposalCard(ID, "x".repeat(501))).toEqual({
      ok: false,
      error: { code: "invalid_input" },
    });
  });
});

describe("the card the browser gets", () => {
  it("reads the record's name from the database, with a link to it", async () => {
    const r = await getProposalCard(ID);
    expect(m.runAction).toHaveBeenCalledWith("get_record_name", {
      entity: "contact",
      id: CONTACT,
    });
    expect(r).toMatchObject({
      ok: true,
      card: {
        record: {
          state: "found",
          name: "Stored Name",
          href: `/contacts/${CONTACT}`,
        },
      },
    });
  });

  it("shows the name as stored: hidden characters and length kept", async () => {
    const raw = `Ac\u200Bme ${"x".repeat(400)}`;
    m.runAction.mockImplementation(async (name: string) =>
      name === "get_proposal"
        ? { ok: true, data: view() }
        : { ok: true, data: { name: raw } },
    );
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { name: raw } },
    });
  });

  it("says who proposed it: the assistant, or the app by host and name", async () => {
    expect(await getProposalCard(ID)).toMatchObject({
      card: { source: { kind: "assistant" } },
    });
    for (const [clientName, host, verified] of [
      ["Acme", "apps.example.test", true],
      ["Acme", "client-1", false],
      [null, null, false],
    ] as const) {
      m.runAction.mockImplementation(async (n: string) =>
        n === "get_proposal"
          ? {
              ok: true,
              data: view({
                channel: "mcp",
                clientName,
                clientHost: host,
                clientHostVerified: verified,
              }),
            }
          : { ok: true, data: { name: "N" } },
      );
      expect(await getProposalCard(ID)).toMatchObject({
        card: { source: { kind: "app", name: clientName, host, verified } },
      });
    }
  });

  it("a kind of record with no name reader says so, not that it failed", async () => {
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({ capability: "update_unknown_thing" }),
    }));
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { state: "unread" } },
    });
    expect(m.runAction).toHaveBeenCalledTimes(1);
  });

  it("holds only what the card shows", async () => {
    m.runAction.mockImplementation(async (name: string) =>
      name === "get_proposal"
        ? {
            ok: true,
            data: view({
              input: { id: CONTACT, city: "Patras" },
              error: "insert failed $1",
              tooLarge: false,
            }),
          }
        : {
            ok: true,
            data: { name: "N", vatNumber: "123456789" },
          },
    );
    const r = await getProposalCard(ID);
    expect(Object.keys((r as { card: object }).card).sort()).toEqual([
      "diff",
      "entity",
      "failed",
      "fields",
      "id",
      "note",
      "operation",
      "record",
      "revision",
      "source",
      "status",
      "tooLarge",
    ]);
    const text = JSON.stringify(r);
    expect(text).not.toContain("123456789");
    expect(text).not.toContain("insert failed");
    expect(r).toMatchObject({ card: { failed: true } });
  });

  it("a record that is gone, or cannot be read, is told apart", async () => {
    m.runAction.mockImplementation(async (name: string) =>
      name === "get_proposal"
        ? { ok: true, data: view() }
        : { ok: false, error: { code: "not_found", message: "x" } },
    );
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { state: "failed" } },
    });
    m.runAction.mockImplementation(async (name: string) =>
      name === "get_proposal"
        ? { ok: true, data: view() }
        : { ok: false, error: { code: "internal", message: "x" } },
    );
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { state: "failed" } },
    });
  });

  it("a create has no record; an id that is no UUID is never read", async () => {
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({ capability: "create_contact", input: { company: "A" } }),
    }));
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { state: "none" }, operation: "create" },
    });
    m.runAction.mockClear();
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({ input: { id: "../etc" } }),
    }));
    expect(await getProposalCard(ID)).toMatchObject({
      card: { record: { state: "failed" } },
    });
    expect(m.runAction).toHaveBeenCalledTimes(1);
  });

  it("a change too large to show arrives with no diff", async () => {
    m.runAction.mockImplementation(async () => ({
      ok: true,
      data: view({
        tooLarge: true,
        diff: { $tooLarge: { before: null, after: true } },
      }),
    }));
    const r = (await getProposalCard(ID)) as {
      card: { tooLarge: boolean; diff: object };
    };
    expect(r.card.tooLarge).toBe(true);
    expect(r.card.diff).toEqual({});
  });

  it("an id that is no UUID is not found and reads nothing", async () => {
    expect(await getProposalCard("x")).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
    expect(m.runAction).not.toHaveBeenCalled();
  });

  it("the demo account's refusal arrives with its reason", async () => {
    m.runAction.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "forbidden",
        message: "x",
        issues: [{ path: "reason", message: "demo" }],
      },
    });
    expect(await getProposalCard(ID)).toEqual({
      ok: false,
      error: { code: "forbidden", reason: "demo" },
    });
  });
});
