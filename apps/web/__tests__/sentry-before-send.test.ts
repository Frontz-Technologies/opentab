import { describe, it, expect } from "vitest";
import { beforeSend } from "@/lib/sentry/before-send";
import { hostOnlyBreadcrumb } from "@/lib/sentry/trace-options";

interface PartialEvent {
  request?: { url?: string };
}

function fakeEvent(url?: string): PartialEvent {
  return url ? { request: { url } } : {};
}

describe("beforeSend", () => {
  it("drops events whose request URL is /api/healthz", () => {
    expect(
      beforeSend(
        fakeEvent("https://app.opentab.tech/api/healthz") as never,
        {
          originalException: new Error("ignored"),
        } as never,
      ),
    ).toBeNull();
  });

  it("drops Next.js static-asset events", () => {
    expect(
      beforeSend(
        fakeEvent("https://app.opentab.tech/_next/static/abc.js") as never,
        { originalException: new Error("ignored") } as never,
      ),
    ).toBeNull();
  });

  it("drops Next.js image optimisation events", () => {
    expect(
      beforeSend(
        fakeEvent("https://app.opentab.tech/_next/image?url=x") as never,
        { originalException: new Error("ignored") } as never,
      ),
    ).toBeNull();
  });

  it("drops Better Auth deliberate Invalid* errors", () => {
    for (const message of [
      "Invalid redirectURL: https://app.opentab.tech/reset-password",
      "Invalid origin: https://app.opentab.tech",
      "Invalid callbackURL: /dashboard",
    ]) {
      expect(
        beforeSend(
          fakeEvent("https://app.opentab.tech/api/auth/x") as never,
          {
            originalException: new Error(message),
          } as never,
        ),
      ).toBeNull();
    }
  });

  it("forwards real errors on real routes", () => {
    const event = fakeEvent("https://app.opentab.tech/dashboard");
    expect(
      beforeSend(
        event as never,
        {
          originalException: new TypeError(
            "Cannot read properties of null (reading 'user')",
          ),
        } as never,
      ),
    ).toBe(event);
  });

  it("forwards events when no request URL is present (server-side throw)", () => {
    const event: PartialEvent = {};
    expect(
      beforeSend(
        event as never,
        {
          originalException: new Error("server crashed"),
        } as never,
      ),
    ).toBe(event);
  });

  it("treats string originalException safely", () => {
    const event = fakeEvent("https://app.opentab.tech/dashboard");
    expect(
      beforeSend(
        event as never,
        {
          originalException: "some non-Error value" as never,
        } as never,
      ),
    ).toBe(event);
  });

  it("does NOT drop a URL that merely contains a noise fragment mid-path", () => {
    // Regression: previous version used url.includes(fragment), which
    // would have wrongly dropped any path embedding "/api/healthz".
    const event = fakeEvent("https://app.opentab.tech/foo/api/healthz/bar");
    expect(
      beforeSend(
        event as never,
        {
          originalException: new TypeError("real bug here"),
        } as never,
      ),
    ).toBe(event);
  });

  it("scrubs the exception values and the message", () => {
    const event = {
      message: "mail to jane@example.com failed",
      exception: {
        values: [
          { type: "Error", value: "bad file Receipt.pdf for 987654321" },
        ],
      },
    };
    const out = beforeSend(
      event as never,
      { originalException: new Error("x") } as never,
    );
    expect(out?.message).toBe("mail to [email] failed");
    expect(out?.exception?.values?.[0].value).toBe(
      "bad file [file] for [number]",
    );
  });
});

describe("hostOnlyBreadcrumb", () => {
  it("drops console breadcrumbs and keeps others", () => {
    expect(
      hostOnlyBreadcrumb({ category: "console", message: "a@b.com" }),
    ).toBeNull();
    const crumb = { category: "ui.click", message: "ok" };
    expect(hostOnlyBreadcrumb(crumb)).toBe(crumb);
  });

  it.each(["http", "fetch"])(
    "keeps the origin only on %s breadcrumbs",
    (category) => {
      const out = hostOnlyBreadcrumb({
        category,
        data: { url: "https://api.example.com/v1/x?email=a@b.com" },
      });
      expect(out?.data).toEqual({ url: "https://api.example.com" });
    },
  );
});
