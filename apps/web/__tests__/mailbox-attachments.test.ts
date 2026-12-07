import { describe, it, expect } from "vitest";
import type { MessageStructureObject } from "imapflow";
import { pickAttachmentParts } from "@/lib/mailbox/attachments";
import { MAX_ENCODED_BYTES } from "@/lib/mailbox/limits";

const leaf = (
  part: string,
  type: string,
  size: number,
  name?: string,
  extra: Partial<MessageStructureObject> = {},
): MessageStructureObject => ({
  part,
  type,
  size,
  ...(name ? { dispositionParameters: { filename: name } } : {}),
  ...extra,
});

const multi = (
  type: string,
  childNodes: MessageStructureObject[],
): MessageStructureObject => ({ type, childNodes });

const mixed = (...nodes: MessageStructureObject[]) =>
  multi("multipart/mixed", nodes);

describe("pickAttachmentParts", () => {
  it("keeps a pdf with its name and ignores a plain body", () => {
    const { parts, skipped } = pickAttachmentParts(
      mixed(
        leaf("1", "text/plain", 100),
        leaf("2", "application/pdf", 50000, "report.pdf"),
      ),
    );
    expect(parts).toEqual([
      {
        partId: "2",
        name: "report.pdf",
        encodedSize: 50000,
        declaredType: "application/pdf",
      },
    ]);
    expect(skipped).toEqual([]);
  });

  it("keeps document order across nested multiparts", () => {
    const { parts } = pickAttachmentParts(
      mixed(
        multi("multipart/alternative", [
          leaf("1", "text/plain", 50),
          leaf("2", "text/html", 200),
        ]),
        multi("multipart/mixed", [
          leaf("3", "application/pdf", 10000, "a.pdf"),
          leaf("4", "image/jpeg", 20000, "b.jpg"),
        ]),
      ),
    );
    expect(parts.map((p) => p.partId)).toEqual(["3", "4"]);
  });

  it("takes 10 of 500 pdfs and ends without an error", () => {
    const children = Array.from({ length: 500 }, (_, i) =>
      leaf(String(i + 1), "application/pdf", 10000, `f${i}.pdf`),
    );
    const { parts, skipped } = pickAttachmentParts(mixed(...children));
    expect(parts).toHaveLength(10);
    const reasons = new Set(skipped.map((s) => s.reason));
    expect(reasons).toEqual(new Set(["too_many", "too_complex"]));
  });

  it("survives a depth bomb of 10000 nested multiparts", () => {
    let node: MessageStructureObject = leaf(
      "1",
      "application/pdf",
      9999,
      "d.pdf",
    );
    for (let i = 0; i < 10000; i++) node = mixed(node);
    const { parts, skipped } = pickAttachmentParts(node);
    expect(parts).toEqual([]);
    expect(skipped.some((s) => s.reason === "too_complex")).toBe(true);
  });

  it("never opens a nested mail", () => {
    const nested: MessageStructureObject = {
      part: "1",
      type: "message/rfc822",
      childNodes: [leaf("1.1", "application/pdf", 10000, "inner.pdf")],
    };
    const { parts, skipped } = pickAttachmentParts(mixed(nested));
    expect(parts).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["nested_mail"]);
  });

  it("skips a picture inside multipart/related, keeps it in mixed", () => {
    const png = leaf("1", "image/png", 50000, "chart.png");
    const related = pickAttachmentParts(multi("multipart/related", [png]));
    expect(related.parts).toEqual([]);
    expect(related.skipped.map((s) => s.reason)).toEqual(["inline_image"]);
    expect(pickAttachmentParts(mixed(png)).parts).toHaveLength(1);
  });

  it("skips a tiny image but keeps a tiny pdf", () => {
    const tinyJpg = pickAttachmentParts(
      mixed(leaf("1", "image/jpeg", 5000, "t.jpg")),
    );
    expect(tinyJpg.skipped.map((s) => s.reason)).toEqual(["too_small"]);
    const tinyPdf = pickAttachmentParts(
      mixed(leaf("1", "application/pdf", 5000, "t.pdf")),
    );
    expect(tinyPdf.parts).toHaveLength(1);
  });

  it("keeps an Apple-style inline photo with a Content-ID", () => {
    const { parts } = pickAttachmentParts(
      mixed(
        leaf("1", "image/jpeg", 200000, "photo.jpg", {
          disposition: "inline",
          id: "<cid@host>",
        }),
        leaf("2", "application/pdf", 90000, "bill.pdf", {
          disposition: "inline",
          id: "<cid2@host>",
        }),
      ),
    );
    expect(parts.map((p) => p.partId)).toEqual(["1", "2"]);
  });

  it("names a zip bad_type and follows the name of an octet-stream", () => {
    const { parts, skipped } = pickAttachmentParts(
      mixed(
        leaf("1", "application/zip", 100000, "archive.zip"),
        leaf("2", "application/octet-stream", 10000, "scan.PDF"),
        leaf("3", "application/octet-stream", 10000, "x.bin"),
      ),
    );
    expect(parts.map((p) => p.partId)).toEqual(["2"]);
    expect(skipped.map((s) => s.reason)).toEqual(["bad_type", "bad_type"]);
  });

  it("keeps files sent as image/jpg, application/x-pdf or octet-stream with an image name", () => {
    const { parts, skipped } = pickAttachmentParts(
      mixed(
        leaf("1", "image/jpg", 20000, "photo.jpg"),
        leaf("2", "application/x-pdf", 20000, "bill.pdf"),
        leaf("3", "application/octet-stream", 20000, "scan.JPEG"),
        leaf("4", "application/octet-stream", 20000, "scan.png"),
        leaf("5", "application/octet-stream", 20000, "scan.jpg.exe"),
      ),
    );
    expect(parts.map((p) => p.partId)).toEqual(["1", "2", "3", "4"]);
    expect(skipped.map((s) => s.reason)).toEqual(["bad_type"]);
  });

  it("holds an octet-stream picture to the picture rules", () => {
    const { parts, skipped } = pickAttachmentParts(
      mixed(leaf("1", "application/octet-stream", 100, "logo.png")),
    );
    expect(parts).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["too_small"]);
  });

  it("does not choose a part over the encoded size limit", () => {
    const { parts, skipped } = pickAttachmentParts(
      mixed(leaf("1", "application/pdf", MAX_ENCODED_BYTES + 1, "huge.pdf")),
    );
    expect(parts).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["too_large"]);
  });

  it("cleans hostile names", () => {
    const { parts } = pickAttachmentParts(
      mixed(leaf("1", "application/pdf", 10000, "‮evil/../x.pdf")),
    );
    expect(parts[0].name).not.toMatch(/[‮/]/);
  });

  it("treats a mail that is one single part as part 1", () => {
    const { parts } = pickAttachmentParts({
      type: "application/pdf",
      size: 9000,
    } as MessageStructureObject);
    expect(parts.map((p) => p.partId)).toEqual(["1"]);
  });

  it("returns nothing for no structure", () => {
    expect(pickAttachmentParts(null)).toEqual({ parts: [], skipped: [] });
  });
});
