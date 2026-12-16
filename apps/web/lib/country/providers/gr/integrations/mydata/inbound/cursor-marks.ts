// MARKs are int64 values and exceed 2^53, so they are handled as strings and
// compared as BigInt. Never convert them with Number().

const MAX_MARK = BigInt("9223372036854775807");

export function parseMark(s: string): bigint {
  if (!/^\d{1,19}$/.test(s)) throw new Error("Invalid MARK");
  const v = BigInt(s);
  if (v > MAX_MARK) throw new Error("MARK out of range");
  return v;
}

export function isValidMark(s: unknown): s is string {
  if (typeof s !== "string") return false;
  try {
    parseMark(s);
    return true;
  } catch {
    return false;
  }
}

export function compareMark(a: string, b: string): -1 | 0 | 1 {
  const av = parseMark(a);
  const bv = parseMark(b);
  if (av < bv) return -1;
  if (av > bv) return 1;
  return 0;
}

/** Smallest MARK as a canonical string (no leading zeros), or null if empty. */
export function minMark(list: string[]): string | null {
  if (list.length === 0) return null;
  let min = parseMark(list[0]!);
  for (let i = 1; i < list.length; i++) {
    const v = parseMark(list[i]!);
    if (v < min) min = v;
  }
  return min.toString();
}

/** Largest MARK as a canonical string (no leading zeros), or null if empty. */
export function maxMark(list: string[]): string | null {
  if (list.length === 0) return null;
  let max = parseMark(list[0]!);
  for (let i = 1; i < list.length; i++) {
    const v = parseMark(list[i]!);
    if (v > max) max = v;
  }
  return max.toString();
}
