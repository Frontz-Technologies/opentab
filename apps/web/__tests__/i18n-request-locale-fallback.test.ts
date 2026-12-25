import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// next-intl's getRequestConfig returns a function whose argument is invoked
// at request time. We capture that callback so each test case can drive it.
const { cookieGet, getSessionMock } = vi.hoisted(() => ({
  cookieGet: vi.fn<(name: string) => { value: string } | undefined>(),
  getSessionMock: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getRequestConfig: (cb: (...args: unknown[]) => unknown) => cb,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: cookieGet }),
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

beforeEach(() => {
  cookieGet.mockReset();
  getSessionMock.mockReset();
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function loadHandler() {
  const mod = await import("../i18n/request");
  // getRequestConfig was mocked to return its callback unmodified.
  return mod.default as () => Promise<{
    locale: string;
    messages: unknown;
  }>;
}

describe("i18n/request locale resolution", () => {
  it("uses the cookie when signed out", async () => {
    cookieGet.mockReturnValue({ value: "el" });
    getSessionMock.mockResolvedValue(null);

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("el");
  });

  it("prefers the signed-in user's own language over the cookie", async () => {
    // Somebody saved English on this browser; this user chose Greek.
    cookieGet.mockReturnValue({ value: "en" });
    getSessionMock.mockResolvedValue({
      user: { id: "user-1", locale: "el", localeSaved: true },
    });

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("el");
  });

  it("uses the cookie when the signed-in user saved no language", async () => {
    cookieGet.mockReturnValue({ value: "el" });
    getSessionMock.mockResolvedValue({
      user: { id: "user-1", locale: "en", localeSaved: false },
    });

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("el");
  });

  it("uses the cookie when the session read rejects", async () => {
    cookieGet.mockReturnValue({ value: "es" });
    getSessionMock.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("es");
  });

  it("falls back to the session's stored locale when cookie is absent", async () => {
    cookieGet.mockReturnValue(undefined);
    getSessionMock.mockResolvedValue({
      user: { id: "user-1", locale: "es", localeSaved: true },
    });

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("es");
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });

  it("returns 'en' when cookie absent and no session", async () => {
    cookieGet.mockReturnValue(undefined);
    getSessionMock.mockResolvedValue(null);

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("en");
  });

  it("treats invalid cookie value as missing and falls through", async () => {
    cookieGet.mockReturnValue({ value: "xx" });
    getSessionMock.mockResolvedValue(null);

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("en");
  });

  it("returns 'en' when cookie absent and the session holds the default", async () => {
    cookieGet.mockReturnValue(undefined);
    getSessionMock.mockResolvedValue({ user: { id: "user-1", locale: "en" } });

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("en");
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });

  it("returns 'en' when cookie absent and the session holds an unsupported locale", async () => {
    cookieGet.mockReturnValue(undefined);
    getSessionMock.mockResolvedValue({ user: { id: "user-1", locale: "de" } });

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("en");
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });

  it("returns 'en' when cookie absent and the session read rejects", async () => {
    cookieGet.mockReturnValue(undefined);
    getSessionMock.mockRejectedValue(new Error("boom"));
    // The implementation logs a warning via console.warn — silence it for
    // this test only so vitest's reporter stays clean.
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    const handler = await loadHandler();
    const result = await handler();

    expect(result.locale).toBe("en");
    expect(warnSpy).toHaveBeenCalledWith(
      "[i18n] locale fallback session lookup failed",
      expect.any(Error),
    );
  });
});
