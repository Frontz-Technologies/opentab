import { describe, it, expect, vi, beforeEach } from "vitest";

const { getSessionMock, dbSpy } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  dbSpy: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get: () => {
        dbSpy();
        throw new Error("db should not be touched");
      },
    },
  ),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));

import {
  commitImport,
  getSampleCsv,
} from "../../app/(app)/import/[entity]/actions";
import {
  cleanupImport,
  getAiSuggestions,
  uploadImportCsv,
} from "../../app/(app)/import/[entity]/temp-file-actions";

describe("commitImport / getSampleCsv role guard", () => {
  beforeEach(() => {
    getSessionMock.mockReset();
    dbSpy.mockReset();
  });

  it("commitImport throws Unauthorized when no session", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(
      commitImport({
        entityKey: "contacts",
        importId: "tmp_x",
        mapping: {},
        skippedByUser: [],
        autoCreateToggles: {},
      }),
    ).rejects.toThrow(/Unauthorized/);
    expect(dbSpy).not.toHaveBeenCalled();
  });

  it("commitImport is refused for member sessions", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "o" },
      user: { id: "u" },
      role: "member",
    });
    const result = await commitImport({
      entityKey: "contacts",
      importId: "tmp_x",
      mapping: {},
      skippedByUser: [],
      autoCreateToggles: {},
    });
    expect(result).toMatchObject({ ok: false, error: "forbidden" });
    expect(dbSpy).not.toHaveBeenCalled();
  });

  it("commitImport is refused for accountant sessions", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "o" },
      user: { id: "u" },
      role: "accountant",
    });
    const result = await commitImport({
      entityKey: "contacts",
      importId: "tmp_x",
      mapping: {},
      skippedByUser: [],
      autoCreateToggles: {},
    });
    expect(result).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("getSampleCsv throws Unauthorized when no session", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(getSampleCsv("contacts")).rejects.toThrow(/Unauthorized/);
  });

  it("getSampleCsv returns forbidden for member sessions", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "o" },
      user: { id: "u" },
      role: "member",
    });
    await expect(getSampleCsv("contacts")).resolves.toMatchObject({
      error: "forbidden",
    });
  });
});
