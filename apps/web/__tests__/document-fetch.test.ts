import { describe, it, expect, vi } from "vitest";
import { SafeFetchError, UnsafeAddressError } from "@/lib/net-safety";
import type { SafeFetchResponse } from "@/lib/net-safety";
import {
  fetchPdf,
  looksLikeHtml,
  looksLikePdf,
  PROVIDER_REQUEST_HEADERS,
} from "@/lib/document-fetch";

const LINK = "https://provider.example/inv/1";

function pdfBytes(extra = ""): Buffer {
  return Buffer.from(`%PDF-1.4\n${"x".repeat(300)}\n${extra}%%EOF\n`, "latin1");
}

function reply(
  body: Buffer | string,
  over: Partial<SafeFetchResponse> = {},
): typeof import("@/lib/net-safety").safeFetch {
  return vi.fn(async () => ({
    status: 200,
    headers: {},
    body: Buffer.from(body),
    url: LINK,
    ...over,
  })) as never;
}

function failing(err: unknown) {
  return vi.fn(async () => {
    throw err;
  }) as never;
}

describe("looksLikePdf", () => {
  it("accepts a whole PDF", () => {
    expect(looksLikePdf(pdfBytes())).toBe(true);
  });
  it("refuses a body that only starts like a PDF", () => {
    expect(looksLikePdf(Buffer.from("%PDF-1.4\n" + "x".repeat(400)))).toBe(
      false,
    );
  });
  it("refuses a cut-off PDF (end marker far from the end)", () => {
    const body = Buffer.concat([pdfBytes(), Buffer.alloc(5000, 0x20)]);
    expect(looksLikePdf(body)).toBe(false);
  });
  it("refuses HTML, empty and tiny bodies", () => {
    expect(looksLikePdf(Buffer.from("<html>%PDF-</html>"))).toBe(false);
    expect(looksLikePdf(Buffer.alloc(0))).toBe(false);
    expect(looksLikePdf(Buffer.from("%PDF-%%EOF"))).toBe(false);
  });
});

describe("looksLikeHtml", () => {
  it("detects by type or by start", () => {
    expect(looksLikeHtml(Buffer.from("x"), "text/html; charset=utf-8")).toBe(
      true,
    );
    expect(looksLikeHtml(Buffer.from("  <!DOCTYPE html><p>"), undefined)).toBe(
      true,
    );
    expect(looksLikeHtml(Buffer.from("<HTML>"), "application/pdf")).toBe(true);
    expect(looksLikeHtml(pdfBytes(), "application/pdf")).toBe(false);
  });
});

describe("fetchPdf", () => {
  it("returns the bytes of a real PDF whatever the header says", async () => {
    const out = await fetchPdf(
      LINK,
      reply(pdfBytes(), { headers: { "content-type": "text/plain" } }),
      "org-1",
    );
    expect(out.kind).toBe("pdf");
  });

  it("makes no request for a link the policy refuses", async () => {
    const f = reply(pdfBytes());
    for (const bad of [
      "http://provider.example/a",
      "https://provider.example:8443/a",
      "https://10.0.0.1/a",
      "https://intranet/a",
    ]) {
      expect(await fetchPdf(bad, f, "org-1")).toMatchObject({
        kind: "blocked",
      });
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses a download that ended on another port or a bare host after a redirect", async () => {
    for (const url of [
      "https://provider.example:8443/x.pdf",
      "https://intranet/x.pdf",
    ]) {
      expect(await fetchPdf(LINK, reply(pdfBytes(), { url }), "org-1")).toEqual(
        {
          kind: "blocked",
          reason: "unsafe_redirect",
        },
      );
    }
  });

  it("sends only the allowed headers, no private option, 3 redirects at most", async () => {
    const f = reply(pdfBytes());
    await fetchPdf(LINK, f, "org-1");
    const opts = (f as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as Record<string, unknown>;
    expect(opts.headers).toEqual({ ...PROVIDER_REQUEST_HEADERS });
    expect(Object.keys(opts.headers as object).sort()).toEqual([
      "Accept",
      "Accept-Encoding",
      "User-Agent",
    ]);
    expect(opts).not.toHaveProperty("allowPrivate");
    expect(opts.maxRedirects).toBe(3);
    expect(opts.allowedPorts).toEqual([443]);
    expect(opts.maxBytes).toBe(10 * 1024 * 1024);
  });

  it("never stores a login page or other text served as a PDF", async () => {
    expect(
      await fetchPdf(
        LINK,
        reply("<html><input type=password></html>", {
          headers: { "content-type": "application/pdf" },
        }),
        "org-1",
      ),
    ).toMatchObject({ kind: "login_required" });
    expect(await fetchPdf(LINK, reply("hello".repeat(100)), "org-1")).toEqual({
      kind: "not_a_pdf",
    });
    expect(
      await fetchPdf(LINK, reply("%PDF-1.4 " + "x".repeat(400)), "org-1"),
    ).toEqual({
      kind: "not_a_pdf",
    });
  });

  it("reports HTTP errors with a capped Retry-After", async () => {
    expect(await fetchPdf(LINK, reply("", { status: 403 }), "org-1")).toEqual({
      kind: "http",
      status: 403,
      retryAfterSec: undefined,
    });
    expect(
      await fetchPdf(
        LINK,
        reply("", { status: 429, headers: { "retry-after": "999999999" } }),
        "org-1",
      ),
    ).toEqual({ kind: "http", status: 429, retryAfterSec: 86_400 });
  });

  it("maps client errors", async () => {
    expect(
      await fetchPdf(LINK, failing(new UnsafeAddressError("private")), "org-1"),
    ).toEqual({ kind: "blocked", reason: "unsafe_address" });
    expect(
      await fetchPdf(
        LINK,
        failing(new SafeFetchError("Too many redirects")),
        "org-1",
      ),
    ).toMatchObject({ kind: "blocked" });
    expect(
      await fetchPdf(
        LINK,
        failing(new SafeFetchError("Response too large")),
        "org-1",
      ),
    ).toEqual({ kind: "too_large" });
    expect(
      await fetchPdf(
        LINK,
        failing(new SafeFetchError("Request timed out")),
        "org-1",
      ),
    ).toEqual({ kind: "transient", reason: "timeout" });
    expect(
      await fetchPdf(LINK, failing(new Error("ECONNRESET")), "org-1"),
    ).toEqual({
      kind: "transient",
      reason: "network",
    });
  });
});
