/**
 * Zero-width space, joiners, directional marks, word joiner, BOM, soft
 * hyphen. None of them shows on screen.
 */
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g;

/**
 * True when the text has at least one visible character. Spaces and
 * invisible marks alone are an empty message. Used by the chat input and by
 * the server, so both agree. The text itself is never changed: a joiner
 * inside real text stays, emoji need it.
 */
export function hasVisibleText(text: string): boolean {
  return text.replace(INVISIBLE, "").trim() !== "";
}
