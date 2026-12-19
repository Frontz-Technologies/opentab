/**
 * Zero-width space, joiners, directional marks, word joiner, BOM, soft
 * hyphen. None of them shows on screen.
 */
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g;

/**
 * True when text has at least one visible character. Never rewrites the text:
 * emoji need joiners.
 */
export function hasVisibleText(text: string): boolean {
  return text.replace(INVISIBLE, "").trim() !== "";
}
