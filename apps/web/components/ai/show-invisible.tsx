/** Controls, format marks, spaces other than " ", characters shown as nothing, and the blank braille cell. */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800](?<![ \n])/gu;
const CHIP = "mx-0.5 rounded bg-warning/20 px-1 font-mono text-xs text-warning";

/** Text with every invisible or right-to-left character shown as its code point. */
export function showInvisible(text: string) {
  const code = (c: string) =>
    (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
  const clean = text.replace(/\r\n?/g, "\n");
  const parts = clean.split(HIDDEN);
  const marks = clean.match(HIDDEN) ?? [];
  if (marks.length === 0) return clean;
  return parts.map((part, i) => (
    <span key={i}>
      {part}
      {marks[i] ? <span className={CHIP}>{`U+${code(marks[i])}`}</span> : null}
    </span>
  ));
}
