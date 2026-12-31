// Pure number formatting: no DB or env reads, usable from client components.
// Database allocation lives in ./sequence-numbers.ts.

export interface NumberFormatOptions {
  prefix: string;
  nextNumber: number;
  digitCount: number;
  includeYear: boolean;
  year?: number;
  month?: number;
  pattern?: string | null;
}

export interface RenderPatternOptions {
  pattern: string;
  prefix: string;
  nextNumber: number;
  year?: number;
  month?: number;
}

// Match {counter:N} before {counter} so the short form can't match first.
export function renderInvoiceNumberPattern(opts: RenderPatternOptions): string {
  const now = new Date();
  const year = (opts.year ?? now.getFullYear()).toString();
  const month = String(opts.month ?? now.getMonth() + 1).padStart(2, "0");

  let out = opts.pattern;
  // {counter:N} first — N is 1..10 by validation; renderer is
  // permissive in case future grammar widens.
  out = out.replace(/\{counter:(\d+)\}/g, (_, n: string) => {
    const width = parseInt(n, 10);
    return String(opts.nextNumber).padStart(width, "0");
  });
  out = out.replace(/\{counter\}/g, () => String(opts.nextNumber));
  // Callbacks keep user prefix from being read as $&, $1, $$ backreferences.
  out = out.replace(/\{prefix\}/g, () => opts.prefix);
  out = out.replace(/\{year\}/g, () => year);
  out = out.replace(/\{month\}/g, () => month);
  return out;
}

export function formatInvoiceNumber(opts: NumberFormatOptions): string {
  if (opts.pattern) {
    return renderInvoiceNumberPattern({
      pattern: opts.pattern,
      prefix: opts.prefix,
      nextNumber: opts.nextNumber,
      year: opts.year,
      month: opts.month,
    });
  }

  // Fallback: existing simple-mode behaviour, byte-for-byte unchanged.
  const padded = String(opts.nextNumber).padStart(opts.digitCount, "0");
  if (opts.includeYear) {
    const year = opts.year ?? new Date().getFullYear();
    return `${opts.prefix}${year}-${padded}`;
  }
  return `${opts.prefix}${padded}`;
}
