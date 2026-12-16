const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Names the file type from its first bytes. A declared type is never used. */
export function sniffFile(head: Buffer): { mime: string; ext: string } | null {
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") {
    return { mime: "application/pdf", ext: "pdf" };
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (head.length >= 8 && PNG.every((b, i) => head[i] === b)) {
    return { mime: "image/png", ext: "png" };
  }
  return null;
}

// Control, bidi and zero-width characters can hide or reorder a name.
const INVISIBLE = new RegExp(
  "[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]",
  "g",
);
const UNSAFE = /[\\/:*?"<>|]/g;

/** A file name safe to store and show: no control or bidi characters, no path. */
export function cleanName(raw: string | null | undefined, max: number): string {
  if (typeof raw !== "string") return "";
  // A lone surrogate (a name in a broken charset can decode to one) is refused
  // by the file store and by jsonb, so it becomes U+FFFD first.
  const text = raw
    .toWellFormed()
    .replace(INVISIBLE, "")
    .replace(UNSAFE, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+/, "");
  return Array.from(text).slice(0, max).join("");
}

/** The name we store: cleaned, cut, and with the extension the bytes prove. */
export function safeFileName(
  name: string | null | undefined,
  ext: string,
): string {
  const bare = (name ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const base = cleanName(bare, 100 - ext.length - 1) || "attachment";
  return `${base}.${ext}`;
}
