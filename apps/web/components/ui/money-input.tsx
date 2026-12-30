"use client";

import { numericFormatter } from "react-number-format";
import { flushSync } from "react-dom";
import {
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { cn } from "@/lib/utils";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  SEPARATORS,
  readMoneyText,
  type NumberFormat,
  type TextReading,
} from "@/lib/validation/money";

type MoneyInputProps = {
  value: string;
  onChange: (next: string) => void;
  decimalScale?: 2 | 4 | 6;
  /** "number" for a quantity or a rate, where "1.500" is 1.5 in any format. */
  readAs?: TextReading;
  allowNegative?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
} & Omit<
  ComponentPropsWithoutRef<"input">,
  // react-number-format's NumericFormat narrows defaultValue to
  // string | number | null; <input>'s defaultValue allows readonly string[]
  // (the multi-select shape). Drop it from the spread so the union is safe.
  "value" | "onChange" | "type" | "step" | "defaultValue"
>;

// What a typed or pasted text means as a plain decimal string ("1234.5").
// The text is read as a whole with readMoneyText, so typing it key by key and
// pasting it give the same amount. Extra decimals are cut, never rounded.
function readDraft(
  text: string,
  format: NumberFormat,
  decimalScale: 2 | 4 | 6,
  readAs: TextReading,
  allowNegative: boolean,
): string {
  const own = SEPARATORS[format].decimal;
  const read = readMoneyText(text, format, readAs);
  const negative = allowNegative && read.startsWith("-");
  const [whole = "", fraction] = read.replace("-", "").split(own);
  const digits = whole.replace(/^0+(?=\d)/, "");
  const cut = fraction?.slice(0, decimalScale);
  if (digits === "" && !cut) return "";
  const number = `${digits || "0"}${cut ? `.${cut}` : ""}`;
  return negative ? `-${number}` : number;
}

// The characters a money field keeps in its text while the user types.
function cleanDraft(text: string, allowNegative: boolean): string {
  const kept = text.replace(/\p{L}{2,}\.?/gu, "").replace(/[^0-9.,-]/g, "");
  const minus = allowNegative && kept.startsWith("-") ? "-" : "";
  return minus + kept.replace(/-/g, "");
}

// The text without the decimals past the limit. The text is read the same way
// as for the saved value, so what stays on screen is what is saved.
function cutDraft(
  text: string,
  format: NumberFormat,
  decimalScale: 2 | 4 | 6,
  readAs: TextReading,
): string {
  const own = SEPARATORS[format].decimal;
  const fraction = readMoneyText(text, format, readAs).split(own)[1];
  const length = fraction?.length ?? 0;
  const trimmed = text.replace(/[.,]+$/, "");
  // With the decimals full, a further separator is dropped like a digit.
  if (length < decimalScale) return text;
  return trimmed.slice(0, trimmed.length - (length - decimalScale));
}

export function MoneyInput({
  value,
  onChange,
  decimalScale = 2,
  readAs = "amount",
  allowNegative = false,
  placeholder,
  disabled,
  className,
  onFocus,
  onBlur,
  ...rest
}: MoneyInputProps) {
  const fmt = useNumberFormat();
  const sep = SEPARATORS[fmt];
  const [focused, setFocused] = useState(false);
  // What the user typed, as typed. It is shown as is until the field loses
  // focus, so typing and pasting the same text give the same amount. Decimals
  // past the limit are cut from it as they are typed.
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useLayoutEffect(() => {
    if (caret.current === null) return;
    inputRef.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  const format = (thousandSeparator: string | false) =>
    value === ""
      ? ""
      : numericFormatter(value, {
          decimalSeparator: sep.decimal,
          thousandSeparator,
          decimalScale,
          allowNegative,
        });

  const shown =
    draft !== null &&
    readDraft(draft, fmt, decimalScale, readAs, allowNegative) === value
      ? draft
      : // No grouping while the field has focus: it would rewrite the text
        // under the cursor.
        format(focused ? false : sep.thousand);

  return (
    <input
      // The iOS decimal keypad has no minus key, so fields that allow a
      // negative keep the default keyboard.
      {...(allowNegative ? {} : { inputMode: "decimal" as const })}
      type="text"
      autoComplete="off"
      placeholder={placeholder}
      disabled={disabled}
      className={cn(
        "h-8 w-full rounded-lg border border-border bg-input px-2.5 py-1 text-sm text-right font-mono outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20",
        className,
      )}
      {...rest}
      ref={inputRef}
      value={shown}
      onChange={(e) => {
        const input = e.target;
        const typed = cleanDraft(input.value, allowNegative);
        const text = cutDraft(typed, fmt, decimalScale, readAs);
        // Showing other text than was typed (a dropped character, a cut
        // decimal) moves the caret to the end: put it back, after the kept
        // characters that were left of it.
        if (text !== input.value) {
          const left = input.value.slice(0, input.selectionStart ?? undefined);
          caret.current = Math.min(
            cleanDraft(left, allowNegative).length,
            text.length,
          );
          // The text may equal the last one: render anyway to restore the caret.
          rerender();
        }
        setDraft(text);
        onChange(readDraft(text, fmt, decimalScale, readAs, allowNegative));
      }}
      onFocus={(e) => {
        const input = e.target;
        const allSelected =
          input.value !== "" &&
          input.selectionStart === 0 &&
          input.selectionEnd === input.value.length;
        // Dropping the grouping rewrites the text, which clears a select-all
        // (tabbing in, then typing would append). Put it back.
        flushSync(() => {
          setDraft(null);
          setFocused(true);
        });
        if (allSelected) input.select();
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setDraft(null);
        setFocused(false);
        onBlur?.(e);
      }}
    />
  );
}
