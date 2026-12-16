import { beforeEach, describe, expect, it, vi } from "vitest";

const { drain, info } = vi.hoisted(() => ({ drain: vi.fn(), info: vi.fn() }));

vi.mock("../../../lib/jobs/outbox", () => ({ drainOutbox: drain }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info, warn: vi.fn(), error: vi.fn() }),
}));

import { processOutboxDrain } from "../../../lib/jobs/processors/outbox-drain";

describe("processOutboxDrain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the drain result and logs when rows were handled", async () => {
    drain.mockResolvedValue({ sent: 2, failed: 1, dead: 0 });
    await expect(processOutboxDrain()).resolves.toEqual({
      sent: 2,
      failed: 1,
      dead: 0,
    });
    expect(info).toHaveBeenCalledWith("outbox drained", {
      sent: 2,
      failed: 1,
      dead: 0,
    });
  });

  it("stays quiet when the outbox is empty", async () => {
    drain.mockResolvedValue({ sent: 0, failed: 0, dead: 0 });
    await processOutboxDrain();
    expect(info).not.toHaveBeenCalled();
  });
});
