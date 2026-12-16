import { z } from "zod";

const MAX_CURSOR_LENGTH = 400;

/** Escapes `%` and `_` (and the escape character `!`) for `LIKE ... ESCAPE '!'`. */
export function escapeLike(s: string): string {
  return s.replace(/[!%_]/g, (m) => `!${m}`);
}

/**
 * Position of the last row of a page: its date (null when it has none),
 * type and id. It holds no organisation: the organisation always comes from
 * the caller's context, so a cursor from another organisation points at
 * nothing of theirs.
 */
export type SearchCursor = {
  d: string | null;
  t: "expense" | "invoice" | "source";
  i: string;
};

const cursorSchema = z
  .object({
    d: z.union([z.iso.date(), z.null()]),
    t: z.enum(["expense", "invoice", "source"]),
    i: z.uuid(),
  })
  .strict();

export function encodeCursor(c: SearchCursor): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

/** Null for anything that is not a cursor this module made; never throws. */
export function decodeCursor(raw: string): SearchCursor | null {
  try {
    if (raw.length > MAX_CURSOR_LENGTH) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const json = Buffer.from(raw, "base64url").toString("utf8");
    return cursorSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}
