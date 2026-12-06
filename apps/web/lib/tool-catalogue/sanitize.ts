import { z } from "zod";

/**
 * Makes a string from a third-party document safe to show or hand to a
 * model: no links, markdown or HTML characters, no control characters or
 * line breaks, one line, at most `max` code points. Idempotent.
 */
export function sanitizeUntrusted(input: string, max = 80): string {
  let s = input.normalize("NFC");
  s = s
    .replace(/\b(?:https?|ftp|file|data|javascript):[^\s)\]>]*/gi, " ")
    .replace(/\bwww\.[^\s)\]>]*/gi, " ");
  s = s.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
  s = s
    .replace(/!(?=\[)/g, "")
    .replace(/&#?\w+;/g, " ")
    .replace(/[[\]()<>*_`~#|\\{}]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  const points = Array.from(s);
  if (points.length > max) {
    s = points
      .slice(0, max - 3)
      .join("")
      .trimEnd()
      .concat("...");
  }
  return s;
}

/** Zod string that fails to parse unless it is already sanitized. */
export function untrustedText(max = 80) {
  return z
    .string()
    .max(max)
    .refine((s) => sanitizeUntrusted(s, max) === s, {
      message: "untrusted text must be sanitized",
    });
}
