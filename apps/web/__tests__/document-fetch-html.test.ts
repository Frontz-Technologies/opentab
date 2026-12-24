import { describe, it, expect, vi } from "vitest";
import { fetchPdf, findPdfLink } from "@/lib/document-fetch";
import type { safeFetch } from "@/lib/net-safety";

const PAGE = "https://provider.example/view/77";
const NONE = { mark: null, number: null };
const page = (body: string) =>
  Buffer.from(`<!doctype html><html>${body}</html>`);
const PDF = Buffer.from(`%PDF-1.4\n${"x".repeat(300)}\n%%EOF\n`, "latin1");

describe("findPdfLink", () => {
  it("takes the one same-site PDF link, relative or absolute", () => {
    expect(
      findPdfLink(page('<a href="/files/a.PDF">Download</a>'), PAGE, NONE),
    ).toEqual({ kind: "link", url: "https://provider.example/files/a.PDF" });
    expect(
      findPdfLink(
        page('<a type="application/pdf" href="dl?id=1">x</a>'),
        PAGE,
        NONE,
      ),
    ).toEqual({ kind: "link", url: "https://provider.example/view/dl?id=1" });
  });

  it("reports a login page, even with a PDF link on it", () => {
    expect(
      findPdfLink(
        page('<form><input type="PASSWORD"></form><a href="/terms.pdf">t</a>'),
        PAGE,
        NONE,
      ),
    ).toEqual({ kind: "login" });
  });

  it("ignores other origins, other schemes and non-PDF links", () => {
    const html = page(
      [
        '<a href="https://evil.example/a.pdf">x</a>',
        '<a href="http://provider.example/a.pdf">x</a>',
        '<a href="javascript:void(0)">x</a>',
        '<a href="/page.html">x</a>',
        '<a href="https://provider.example:8443/a.pdf">x</a>',
      ].join(""),
    );
    expect(findPdfLink(html, PAGE, NONE)).toEqual({ kind: "none" });
  });

  it("finds nothing on a page that needs script", () => {
    expect(
      findPdfLink(
        page('<div id="app"></div><script>load("/a.pdf")</script>'),
        PAGE,
        NONE,
      ),
    ).toEqual({ kind: "none" });
  });

  it("with several links picks the one holding the MARK, else says ambiguous", () => {
    const html = page(
      '<a href="/a/400001234.pdf">1</a><a href="/a/other.pdf">2</a>',
    );
    expect(
      findPdfLink(html, PAGE, { mark: "400001234", number: null }),
    ).toEqual({
      kind: "link",
      url: "https://provider.example/a/400001234.pdf",
    });
    expect(findPdfLink(html, PAGE, NONE)).toEqual({ kind: "ambiguous" });
    expect(
      findPdfLink(
        page('<a href="/a/1.pdf">1</a><a href="/a/1.pdf#top">same</a>'),
        PAGE,
        NONE,
      ),
    ).toMatchObject({ kind: "link" });
  });

  it("reads only the first 512 KiB and 50 anchors", () => {
    const filler = " ".repeat(600 * 1024);
    expect(
      findPdfLink(page(`${filler}<a href="/late.pdf">x</a>`), PAGE, NONE),
    ).toEqual({ kind: "none" });
    const many = Array.from(
      { length: 60 },
      (_, i) => `<a href="/p${i}.html">x</a>`,
    ).join("");
    expect(
      findPdfLink(page(`${many}<a href="/late.pdf">x</a>`), PAGE, NONE),
    ).toEqual({ kind: "none" });
  });
});

describe("fetchPdf through a provider page", () => {
  function site(pages: Record<string, { body: Buffer; type?: string }>) {
    return vi.fn(async (url: string) => {
      const hit = pages[url];
      return {
        status: hit ? 200 : 404,
        headers: hit?.type ? { "content-type": hit.type } : {},
        body: hit?.body ?? Buffer.alloc(0),
        url,
      };
    }) as unknown as typeof safeFetch & ReturnType<typeof vi.fn>;
  }

  it("follows one PDF link on the page and returns the bytes", async () => {
    const f = site({
      [PAGE]: { body: page('<a href="/f/a.pdf">x</a>'), type: "text/html" },
      "https://provider.example/f/a.pdf": { body: PDF },
    });
    expect(await fetchPdf(PAGE, f, "org-1", NONE)).toEqual({
      kind: "pdf",
      bytes: PDF,
    });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("looks both requests up under the organisation's key", async () => {
    const f = site({
      [PAGE]: { body: page('<a href="/f/a.pdf">x</a>'), type: "text/html" },
      "https://provider.example/f/a.pdf": { body: PDF },
    });
    await fetchPdf(PAGE, f, "org-1", NONE);
    expect(
      f.mock.calls.map((c) => (c[1] as { lookupKey: string }).lookupKey),
    ).toEqual(["org-1", "org-1"]);
  });

  it("does not follow a second page, and never stores it", async () => {
    const f = site({
      [PAGE]: { body: page('<a href="/f/a.pdf">x</a>'), type: "text/html" },
      "https://provider.example/f/a.pdf": {
        body: page("<p>sign in</p>"),
        type: "application/pdf",
      },
    });
    expect(await fetchPdf(PAGE, f, "org-1", NONE)).toEqual({
      kind: "not_a_pdf",
    });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("makes no second request for a login page or an ambiguous page", async () => {
    const login = site({
      [PAGE]: { body: page('<input type="password">'), type: "text/html" },
    });
    expect(await fetchPdf(PAGE, login, "org-1", NONE)).toEqual({
      kind: "login_required",
    });
    expect(login).toHaveBeenCalledTimes(1);

    const two = site({
      [PAGE]: {
        body: page('<a href="/1.pdf">1</a><a href="/2.pdf">2</a>'),
        type: "text/html",
      },
    });
    expect(await fetchPdf(PAGE, two, "org-1", NONE)).toEqual({
      kind: "ambiguous_links",
    });
    expect(two).toHaveBeenCalledTimes(1);
  });

  it("returns the page itself when it has no PDF link", async () => {
    const f = site({ [PAGE]: { body: page("<p>hi</p>"), type: "text/html" } });
    expect(await fetchPdf(PAGE, f, "org-1", NONE)).toMatchObject({
      kind: "html",
    });
  });
});
