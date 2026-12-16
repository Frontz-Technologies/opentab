const MAX_NAME_LENGTH = 120;
const MAX_COUNTERPARTY_LENGTH = 40;
const RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function sanitizePart(value: string | null, fallback: string): string {
  if (value === null || value === "") return fallback;

  let s = value.normalize("NFC");
  s = s.replace(/[/\\:*?"<>|\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g, "_");
  s = s.trim();
  s = s.replace(/^\.+/, "");
  s = s.replace(/[.\s]+$/, "");
  s = s.replace(/\.{2,}/g, "_");

  if (s === "") return fallback;
  if (RESERVED_NAME.test(s)) s = `_${s}`;
  return s;
}

function cut(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}

/**
 * Builds the ZIP entry name `YYYY-MM-DD_<counterparty>_<number>.<ext>`.
 * Each part is cleaned so the result has no path separators, reserved
 * characters, `..` or control characters; Unicode letters are kept. The
 * counterparty is cut to 40 code points and the whole name (extension
 * included) to 120.
 */
export function buildEntryName(input: {
  date: string;
  counterparty: string | null;
  number: string | null;
  ext: string;
}): string {
  let counterparty = sanitizePart(input.counterparty, "unknown");
  let number = sanitizePart(input.number, "no-number");

  if (Array.from(counterparty).length > MAX_COUNTERPARTY_LENGTH) {
    counterparty = cut(counterparty, MAX_COUNTERPARTY_LENGTH).replace(
      /[.\s]+$/,
      "",
    );
  }

  let ext = input.ext
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 10);
  if (ext === "") ext = "bin";

  // date + two "_" separators + "." + ext
  const budget =
    MAX_NAME_LENGTH - (Array.from(input.date).length + 3 + ext.length);
  const cpLength = Array.from(counterparty).length;
  const numLength = Array.from(number).length;

  if (cpLength + numLength > budget) {
    number = cut(number, Math.max(0, budget - cpLength));
    counterparty = cut(
      counterparty,
      Math.max(0, budget - Array.from(number).length),
    );
  }

  return `${input.date}_${counterparty}_${number}.${ext}`;
}

const MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/xml": "xml",
  "text/xml": "xml",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/gif": "gif",
};

/**
 * File extension for a stored document: from the mime type, else from the
 * stored file name, else `bin`.
 */
export function extensionFor(mimeType: string, fileName: string): string {
  const fromMime = MIME_EXTENSIONS[mimeType.toLowerCase().split(";")[0].trim()];
  if (fromMime) return fromMime;
  const dot = fileName.lastIndexOf(".");
  const fromName = dot >= 0 ? fileName.slice(dot + 1) : "";
  return /^[A-Za-z0-9]{1,10}$/.test(fromName) ? fromName.toLowerCase() : "bin";
}

/**
 * Makes names unique, ignoring case, keeping the order. The first
 * occurrence keeps its name; later ones get `-2`, `-3`, ... before the
 * extension.
 */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const name of names) {
    if (!seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      result.push(name);
      continue;
    }

    const dot = name.lastIndexOf(".");
    const base = dot >= 0 ? name.slice(0, dot) : name;
    const ext = dot >= 0 ? name.slice(dot) : "";

    let i = 2;
    let candidate = `${base}-${i}${ext}`;
    while (seen.has(candidate.toLowerCase())) {
      i++;
      candidate = `${base}-${i}${ext}`;
    }
    seen.add(candidate.toLowerCase());
    result.push(candidate);
  }

  return result;
}
