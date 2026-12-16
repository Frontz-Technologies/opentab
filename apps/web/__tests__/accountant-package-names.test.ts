import { describe, it, expect } from "vitest";
import {
  buildEntryName,
  extensionFor,
  uniqueNames,
} from "@/lib/accountant-package/file-names";

const base = { date: "2026-03-05", counterparty: "A", number: "1", ext: "pdf" };

describe("buildEntryName", () => {
  it("builds date_counterparty_number.ext", () => {
    expect(
      buildEntryName({ ...base, counterparty: "Acme", number: "INV-1" }),
    ).toBe("2026-03-05_Acme_INV-1.pdf");
  });

  it("keeps Greek letters and strips the trailing dot", () => {
    const result = buildEntryName({ ...base, counterparty: "Εταιρεία Α.Ε." });
    expect(result.startsWith("2026-03-05_Εταιρεία Α.Ε_")).toBe(true);
  });

  it("turns NFD input into the NFC name", () => {
    expect(buildEntryName({ ...base, counterparty: "Café" })).toBe(
      buildEntryName({ ...base, counterparty: "Café" }),
    );
  });

  it("neutralises a path traversal attempt", () => {
    const result = buildEntryName({
      ...base,
      counterparty: "../../etc/passwd",
      number: "X",
    });
    expect(result).not.toContain("/");
    expect(result).not.toContain("\\");
    expect(result).not.toContain("..");
    expect(result).toMatch(/^2026-03-05_[^/\\]+_X\.pdf$/);
  });

  it.each(["/", "\\", ":", "*", "?", '"', "<", ">", "|"])(
    "removes reserved character %s",
    (ch) => {
      const result = buildEntryName({ ...base, counterparty: `ab${ch}cd` });
      expect(result).not.toContain(ch);
    },
  );

  it("removes control characters", () => {
    const result = buildEntryName({ ...base, counterparty: "ab\u0007cd\nef" });
    expect(result).not.toContain("\u0007");
    expect(result).not.toContain("\n");
  });

  it("cuts the counterparty to 40 characters", () => {
    const result = buildEntryName({ ...base, counterparty: "a".repeat(60) });
    expect(result.split("_")[1]).toBe("a".repeat(40));
  });

  it("keeps the whole name within 120 characters and the extension", () => {
    const result = buildEntryName({ ...base, number: "b".repeat(200) });
    expect(Array.from(result).length).toBeLessThanOrEqual(120);
    expect(result.endsWith(".pdf")).toBe(true);
  });

  it("prefixes Windows reserved names", () => {
    expect(buildEntryName({ ...base, counterparty: "CON" })).toContain("_CON");
  });

  it("strips trailing dots", () => {
    expect(buildEntryName({ ...base, counterparty: "Acme..." })).toBe(
      "2026-03-05_Acme_1.pdf",
    );
  });

  it("falls back for missing counterparty and number", () => {
    expect(buildEntryName({ ...base, counterparty: null, number: null })).toBe(
      "2026-03-05_unknown_no-number.pdf",
    );
  });

  it("cleans the extension", () => {
    expect(buildEntryName({ ...base, ext: "PDF" }).endsWith(".pdf")).toBe(true);
    expect(buildEntryName({ ...base, ext: "" }).endsWith(".bin")).toBe(true);
    expect(buildEntryName({ ...base, ext: "../x" }).endsWith("_1.x")).toBe(
      true,
    );
  });
});

describe("buildEntryName direction marks", () => {
  it("replaces bidi and zero-width characters", () => {
    const name = buildEntryName({
      date: "2026-03-01",
      counterparty: "Acme‮fdp.exe​",
      number: "1",
      ext: "pdf",
    });
    expect(name).toBe("2026-03-01_Acme_fdp.exe__1.pdf");
  });
});

describe("extensionFor", () => {
  it("prefers the mime type", () => {
    expect(extensionFor("application/pdf", "scan.dat")).toBe("pdf");
    expect(extensionFor("image/jpeg; charset=x", "a")).toBe("jpg");
  });

  it("falls back to the file name, then bin", () => {
    expect(extensionFor("application/octet-stream", "Scan.TIFF")).toBe("tiff");
    expect(extensionFor("application/octet-stream", "noext")).toBe("bin");
    expect(extensionFor("application/octet-stream", "a.b/../c")).toBe("bin");
  });
});

describe("uniqueNames", () => {
  it("leaves distinct names alone", () => {
    expect(uniqueNames(["a.pdf", "b.pdf"])).toEqual(["a.pdf", "b.pdf"]);
  });

  it("suffixes duplicates with -2, -3", () => {
    expect(uniqueNames(["a.pdf", "a.pdf", "a.pdf"])).toEqual([
      "a.pdf",
      "a-2.pdf",
      "a-3.pdf",
    ]);
  });

  it("compares case-insensitively", () => {
    expect(uniqueNames(["Ab.pdf", "aB.pdf"])).toEqual(["Ab.pdf", "aB-2.pdf"]);
  });

  it("stays unique when a suffixed name already exists", () => {
    const result = uniqueNames(["a.pdf", "a.pdf", "a-2.pdf"]);
    expect(new Set(result.map((n) => n.toLowerCase())).size).toBe(3);
  });

  it("handles names without an extension", () => {
    expect(uniqueNames(["x", "x"])).toEqual(["x", "x-2"]);
  });
});
