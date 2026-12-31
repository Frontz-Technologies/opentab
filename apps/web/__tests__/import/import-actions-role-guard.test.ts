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

import { importRecords } from "../../app/(app)/import/[entity]/actions";
import {
  cleanupImport,
  getAiSuggestions,
  uploadImportCsv,
} from "../../app/(app)/import/[entity]/temp-file-actions";

const input = { unmappedHeaders: ["x"], samplesByHeader: { x: ["1"] } };

// The import itself is refused by its capability (capabilities/import.test.ts).
describe("import actions role guard", () => {
  beforeEach(() => {
    getSessionMock.mockReset();
    dbSpy.mockReset();
  });

  it("every action throws Unauthorized when no session", async () => {
    getSessionMock.mockResolvedValue(null);
    for (const call of [
      () => importRecords({}),
      () => uploadImportCsv(new FormData()),
      () => cleanupImport({ importId: "tmp_x" }),
      () => getAiSuggestions("contacts", input),
    ]) {
      await expect(call()).rejects.toThrow(/Unauthorized/);
    }
    expect(dbSpy).not.toHaveBeenCalled();
  });

  it.each(["member", "accountant"])(
    "a %s session is refused every upload action",
    async (role) => {
      getSessionMock.mockResolvedValue({
        org: { id: "o" },
        user: { id: "u" },
        role,
      });
      expect(await uploadImportCsv(new FormData())).toEqual({
        ok: false,
        error: "forbidden",
      });
      expect(await cleanupImport({ importId: "tmp_x" })).toEqual({
        ok: false,
        error: "forbidden",
      });
      expect(await getAiSuggestions("contacts", input)).toEqual([]);
      expect(dbSpy).not.toHaveBeenCalled();
    },
  );
});
