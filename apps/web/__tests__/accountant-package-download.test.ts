import { describe, it, expect, vi, beforeEach } from "vitest";
import { Readable } from "stream";

const { getSessionMock, getPackageMock, getFileStreamMock, inOrgMock } =
  vi.hoisted(() => ({
    inOrgMock: vi.fn(),
    getSessionMock: vi.fn(),
    getPackageMock: vi.fn(),
    getFileStreamMock: vi.fn(),
  }));

vi.mock("@/lib/tenancy", () => ({ inOrg: inOrgMock }));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/accountant-package", () => ({
  getPackageForDownload: getPackageMock,
}));
vi.mock("@/lib/storage", () => ({ getFileStream: getFileStreamMock }));
vi.mock("@/lib/expenses", () => ({
  isMissingFileError: (e: unknown) =>
    (e as { code?: string })?.code === "ENOENT",
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { GET } from "@/app/api/accountant/packages/[id]/download/route";

const call = () =>
  GET(new Request("http://localhost/x"), {
    params: Promise.resolve({ id: "abc" }),
  });

const readyPackage = {
  id: "abc",
  period: "2026-03",
  filePath: "org-a/packages/abc.zip",
};

describe("GET /api/accountant/packages/[id]/download", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    inOrgMock.mockImplementation((_scope, fn) => fn("tx"));
  });

  it("returns 401 without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(getPackageMock).not.toHaveBeenCalled();
  });

  it("returns 404 and looks up by the session org", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "org-a" },
      user: { id: "user-a" },
    });
    getPackageMock.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(getPackageMock).toHaveBeenCalledWith("org-a", "abc", "tx");
    expect(inOrgMock).toHaveBeenCalledWith(
      { orgId: "org-a", userId: "user-a" },
      expect.any(Function),
      { readOnly: true },
    );
    expect(getFileStreamMock).not.toHaveBeenCalled();
  });

  it("streams the ZIP with download headers", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "org-a" },
      user: { id: "user-a" },
    });
    getPackageMock.mockResolvedValue(readyPackage);
    getFileStreamMock.mockResolvedValue(
      Readable.from([Buffer.from("zipbytes")]),
    );

    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="opentab-2026-03.zip"',
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toBe("zipbytes");
    expect(getFileStreamMock).toHaveBeenCalledWith("org-a/packages/abc.zip", {
      toBrowser: true,
    });
  });

  it("returns 404 when the stored file is gone", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "org-a" },
      user: { id: "user-a" },
    });
    getPackageMock.mockResolvedValue(readyPackage);
    getFileStreamMock.mockRejectedValue(
      Object.assign(new Error("x"), { code: "ENOENT" }),
    );
    expect((await call()).status).toBe(404);
  });

  it("returns 500 on an unexpected storage error", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: "org-a" },
      user: { id: "user-a" },
    });
    getPackageMock.mockResolvedValue(readyPackage);
    getFileStreamMock.mockRejectedValue(new Error("boom"));
    expect((await call()).status).toBe(500);
  });
});
