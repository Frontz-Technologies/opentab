/** Escapes `%` and `_` (and the escape character `!`) for `LIKE ... ESCAPE '!'`. */
export function escapeLike(s: string): string {
  return s.replace(/[!%_]/g, (m) => `!${m}`);
}
