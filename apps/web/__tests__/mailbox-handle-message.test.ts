import { describe, it, expect, vi } from "vitest";
import { Readable } from "node:stream";
import type { MessageStructureObject } from "imapflow";

vi.mock("@/lib/inbox", async () => ({
  stageSourceFile: vi.fn(),
  OrgLockTimeoutError: (await import("@/lib/inbox/lock")).OrgLockTimeoutError,
}));
vi.mock("@/lib/jobs", () => ({ enqueueSourceRead: vi.fn() }));

import {
  createMessageHandler,
  type HandlerDeps,
} from "@/lib/mailbox/handle-message";
import { ZodError } from "zod";
import { OwnSideFault, refusedFileName, StopRun } from "@/lib/mailbox/errors";
import { OrgLockTimeoutError } from "@/lib/inbox/lock";
import { MAX_FILE_BYTES } from "@/lib/mailbox/limits";
import { emptyCounts, type RunCounts } from "@/lib/mailbox/tally";
import type { MailboxMessage } from "@/lib/mailbox/types";

const ORG = "11111111-1111-4111-8111-111111111111";
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200, 1)]);
const ZIP = Buffer.concat([
  Buffer.from("PK\u0003\u0004"),
  Buffer.alloc(200, 2),
]);

const node = (
  part: string,
  type: string,
  name: string,
  size = 1000,
): MessageStructureObject =>
  ({
    part,
    type,
    size,
    dispositionParameters: { filename: name },
  }) as MessageStructureObject;

function mail(
  parts: MessageStructureObject[],
  files: Record<string, Buffer | Error>,
  extra: Partial<MailboxMessage> = {},
) {
  const opened: Readable[] = [];
  const message: MailboxMessage = {
    uid: 7,
    messageId: "<abc@example.test>",
    date: new Date("2026-11-03T10:00:00Z"),
    bodyStructure: {
      type: "multipart/mixed",
      childNodes: [{ part: "1", type: "text/plain" }, ...parts],
    } as MessageStructureObject,
    download: async (partId) => {
      // One stream at a time: the last one must be finished first.
      expect(opened.every((s) => s.destroyed)).toBe(true);
      const file = files[partId];
      if (!file) return null;
      const stream =
        file instanceof Error
          ? new Readable({
              read() {
                this.destroy(file);
              },
            })
          : Readable.from([file]);
      opened.push(stream);
      return stream;
    },
    ...extra,
  };
  return { message, opened };
}

function setup() {
  const staged: {
    name: string;
    mimeType: string;
    externalRef: string;
    mailDate: string;
  }[] = [];
  const queued: string[] = [];
  const deps: HandlerDeps = {
    stage: vi.fn(async (_org, input) => {
      staged.push(input as never);
      return {
        kind: "staged" as const,
        inboxItemId: `row-${staged.length}`,
      };
    }),
    enqueueRead: vi.fn(async (_org, id) => void queued.push(id)),
    now: () => new Date("2026-12-01T00:00:00Z"),
    dayOf: async (_org, at) => at.toISOString().slice(0, 10),
  };
  const tally: Partial<RunCounts> = emptyCounts();
  return {
    deps,
    staged,
    queued,
    tally,
    handler: createMessageHandler(ORG, tally, deps),
  };
}

describe("createMessageHandler", () => {
  it("stages a PDF by its real type and queues one read", async () => {
    const { handler, staged, queued, tally } = setup();
    const { message, opened } = mail(
      [node("2", "application/pdf", "../inv:oice.pdf")],
      { "2": PDF },
    );
    await handler(message);
    expect(staged).toHaveLength(1);
    expect(staged[0]).toMatchObject({
      name: "_inv_oice.pdf",
      mimeType: "application/pdf",
      mailDate: "2026-11-03",
    });
    expect(staged[0].externalRef).toMatch(/^[0-9a-f]{32}#[0-9a-f]{64}$/);
    expect(queued).toEqual(["row-1"]);
    expect(tally).toMatchObject({ messages: 1, received: 1, known: 0 });
    expect(opened.every((s) => s.destroyed)).toBe(true);
  });

  it("follows the bytes, not the name: a zip called .pdf is bad_type", async () => {
    const { handler, staged, tally } = setup();
    const { message } = mail([node("2", "application/pdf", "fake.pdf")], {
      "2": ZIP,
    });
    await handler(message);
    expect(staged).toHaveLength(0);
    expect(tally.skippedByReason).toEqual({ bad_type: 1 });
  });

  it("calls a file that streams past the limit too_large", async () => {
    const { handler, staged, tally } = setup();
    const big = Buffer.concat([
      Buffer.from("%PDF-"),
      Buffer.alloc(MAX_FILE_BYTES + 1),
    ]);
    const { message } = mail([node("2", "application/pdf", "big.pdf", 1000)], {
      "2": big,
    });
    await handler(message);
    expect(staged).toHaveLength(0);
    expect(tally.skippedByReason).toEqual({ too_large: 1 });
  });

  it("calls a DownloadOverflow error too_large and carries on", async () => {
    const { handler, staged, tally } = setup();
    const overflow = Object.assign(new Error("x"), {
      code: "DownloadOverflow",
    });
    const { message } = mail(
      [
        node("2", "application/pdf", "a.pdf"),
        node("3", "application/pdf", "b.pdf"),
      ],
      { "2": overflow, "3": PDF },
    );
    await handler(message);
    expect(staged).toHaveLength(1);
    expect(tally.skippedByReason).toEqual({ too_large: 1 });
  });

  it("counts bytes the organisation already holds as known", async () => {
    const { handler, deps, queued, tally } = setup();
    vi.mocked(deps.stage).mockResolvedValueOnce({ kind: "duplicate" });
    const { message } = mail([node("2", "application/pdf", "a.pdf")], {
      "2": PDF,
    });
    await handler(message);
    expect(queued).toHaveLength(0);
    expect(tally).toMatchObject({ known: 1, received: 0 });
  });

  it("skips a tiny image and a part the server cannot find", async () => {
    const { handler, tally } = setup();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(50),
    ]);
    const { message } = mail(
      [
        node("2", "image/png", "dot.png", 20_000),
        node("3", "application/pdf", "gone.pdf"),
      ],
      { "2": png },
    );
    await handler(message);
    expect(tally.skippedByReason).toEqual({ too_small: 1, bad_type: 1 });
  });

  it("keeps the file when queueing fails", async () => {
    const { handler, deps, tally } = setup();
    vi.mocked(deps.enqueueRead).mockRejectedValueOnce(new Error("redis"));
    const { message } = mail([node("2", "application/pdf", "a.pdf")], {
      "2": PDF,
    });
    await expect(handler(message)).resolves.toBeUndefined();
    expect(tally.received).toBe(1);
  });

  it("fails the mail when storing fails as a fault of our own side, and does not count it (it is read again)", async () => {
    const { handler, deps, tally } = setup();
    vi.mocked(deps.stage).mockRejectedValueOnce(new Error("db"));
    const { message } = mail([node("2", "application/pdf", "a.pdf")], {
      "2": PDF,
    });
    await expect(handler(message)).rejects.toBeInstanceOf(OwnSideFault);
    expect(tally.messages).toBe(0);
  });

  it("ends the run, with no fault, when the organisation's turn is busy", async () => {
    const { handler, deps, tally } = setup();
    vi.mocked(deps.stage).mockRejectedValueOnce(new OrgLockTimeoutError());
    const { message } = mail([node("2", "application/pdf", "a.pdf")], {
      "2": PDF,
    });
    await expect(handler(message)).rejects.toBeInstanceOf(StopRun);
    expect(tally.received).toBe(0);
  });

  it("stores the other parts of a mail when one part always fails, then fails the mail", async () => {
    const { handler, deps, staged, tally } = setup();
    vi.mocked(deps.stage).mockRejectedValueOnce(new Error("db"));
    const { message } = mail(
      [
        node("2", "application/pdf", "a.pdf"),
        node("3", "application/pdf", "b.pdf"),
      ],
      { "2": PDF, "3": Buffer.concat([PDF, Buffer.from("b")]) },
    );
    await expect(handler(message)).rejects.toBeInstanceOf(OwnSideFault);
    expect(staged).toHaveLength(1);
    expect(staged[0].name).toBe("b.pdf");
    expect(tally.messages).toBe(0);
  });

  it("counts nothing against the mail when a bad part comes before a part that hit our own fault", async () => {
    const { handler, deps } = setup();
    vi.mocked(deps.stage)
      .mockRejectedValueOnce(
        Object.assign(new Error("db refused"), { code: "23505" }),
      )
      .mockRejectedValueOnce(new Error("storage down"));
    const { message } = mail(
      [
        node("2", "application/pdf", "a.pdf"),
        node("3", "application/pdf", "b.pdf"),
      ],
      { "2": PDF, "3": Buffer.concat([PDF, Buffer.from("b")]) },
    );
    await expect(handler(message)).rejects.toBeInstanceOf(OwnSideFault);
  });

  it("does not try the other parts when the connection dropped", async () => {
    const { handler, staged } = setup();
    const lost = Object.assign(new Error("connection lost"), {
      code: "NoConnection",
    });
    const { message } = mail(
      [
        node("2", "application/pdf", "a.pdf"),
        node("3", "application/pdf", "b.pdf"),
      ],
      { "2": lost, "3": PDF },
    );
    await expect(handler(message)).rejects.toThrow("connection lost");
    expect(staged).toHaveLength(0);
  });

  it("counts a file the store refuses as invalid against the mail", async () => {
    const { handler, deps } = setup();
    vi.mocked(deps.stage).mockImplementationOnce(async () => {
      throw new ZodError([]);
    });
    const { message } = mail([node("2", "application/pdf", "a.pdf")], {
      "2": PDF,
    });
    const err = await handler(message).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZodError);
  });

  it.each([
    ["22021", "bad data, as the driver raises it"],
    ["23505", "a broken constraint, as the driver raises it"],
  ])(
    "counts a database refusal %s (%s) against the mail, also when Drizzle wraps it",
    async (state) => {
      const raw = Object.assign(new Error("db refused"), { code: state });
      for (const thrown of [raw, new Error("Failed query", { cause: raw })]) {
        const { handler, deps, tally } = setup();
        vi.mocked(deps.stage).mockRejectedValueOnce(thrown);
        const { message } = mail([node("2", "application/pdf", "a.pdf")], {
          "2": PDF,
        });
        const err = await handler(message).catch((e: unknown) => e);
        expect(err).toBe(thrown);
        expect(err).not.toBeInstanceOf(OwnSideFault);
        expect(tally.messages).toBe(0);
      }
    },
  );

  it.each([
    ["08006", "a lost connection"],
    ["53300", "too many connections"],
    ["ECONNREFUSED", "a refused socket"],
  ])(
    "counts nothing against the mail for %s (%s), also when Drizzle wraps it",
    async (code) => {
      const raw = Object.assign(new Error("down"), { code });
      for (const thrown of [raw, new Error("Failed query", { cause: raw })]) {
        const { handler, deps } = setup();
        vi.mocked(deps.stage).mockRejectedValueOnce(thrown);
        const { message } = mail([node("2", "application/pdf", "a.pdf")], {
          "2": PDF,
        });
        await expect(handler(message)).rejects.toBeInstanceOf(OwnSideFault);
      }
    },
  );

  it("remembers the safe name of a file the database refused", async () => {
    const { handler, deps } = setup();
    vi.mocked(deps.stage).mockRejectedValueOnce(
      Object.assign(new Error("db refused"), { code: "22021" }),
    );
    const { message } = mail([node("2", "application/pdf", "../b:ill.pdf")], {
      "2": PDF,
    });
    const err = await handler(message).catch((e: unknown) => e);
    expect(refusedFileName(err)).toBe("_b_ill.pdf");
  });

  it("repairs a lone surrogate in a name before it is stored or tallied", async () => {
    const { handler, deps, staged, tally } = setup();
    // The store refuses a name that is not well formed, like the real one.
    vi.mocked(deps.stage).mockImplementation(async (_org, input) => {
      if (!input.name.isWellFormed()) throw new ZodError([]);
      staged.push(input as never);
      return { kind: "staged" as const, inboxItemId: "row-1" };
    });
    const { message } = mail(
      [
        node("2", "application/pdf", "A\uDC42.pdf"),
        node("3", "application/pdf", "B\uD800.pdf"),
      ],
      { "2": PDF, "3": ZIP },
    );
    await handler(message);
    expect(staged).toHaveLength(1);
    expect(staged[0].name.isWellFormed()).toBe(true);
    const skipped = tally.recentSkipped ?? [];
    expect(skipped).toHaveLength(1);
    expect(skipped[0].name.isWellFormed()).toBe(true);
    expect(JSON.stringify(tally)).not.toMatch(/\\ud[89a-f]/i);
  });

  it("builds a key from the uid when the mail has no Message-ID", async () => {
    const { handler, staged } = setup();
    const { message } = mail(
      [node("2", "application/pdf", "a.pdf")],
      { "2": PDF },
      { messageId: null },
    );
    await handler(message);
    expect(staged[0].externalRef.length).toBeLessThanOrEqual(255);
  });
});
