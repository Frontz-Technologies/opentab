"use client";

import { NumberFormatBase, useNumericFormat } from "react-number-format";
import { flushSync } from "react-dom";
import { useState, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { SEPARATORS, readMoneyText } from "@/lib/validation/money";

type MoneyInputProps = {
  value: string;
  onChange: (next: string) => void;
  decimalScale?: 2 | 4;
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

export function MoneyInput({
  value,
  onChange,
  decimalScale = 2,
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

  const numeric = useNumericFormat({
    // The iOS decimal keypad has no minus key, so fields that allow a
    // negative keep the library default.
    ...(allowNegative ? {} : { inputMode: "decimal" as const }),
    value,
    onValueChange: (values) => onChange(values.value ?? ""),
    decimalSeparator: sep.decimal,
    // No grouping while typing: it would rewrite the text under the cursor.
    thousandSeparator: focused ? false : sep.thousand,
    decimalScale,
    fixedDecimalScale: false,
    allowedDecimalSeparators: [".", ","],
    allowNegative,
    placeholder,
    disabled,
    className: cn(
      "h-8 w-full rounded-lg border border-border bg-input px-2.5 py-1 text-sm text-right font-mono outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20",
      className,
    ),
    ...rest,
    onFocus: (e) => {
      const input = e.target as HTMLInputElement;
      const allSelected =
        input.value !== "" &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length;
      // Dropping the grouping rewrites the text, which clears a select-all
      // (tabbing in, then typing would append). Put it back.
      flushSync(() => setFocused(true));
      if (allSelected) input.select();
      onFocus?.(e);
    },
    onBlur: (e) => {
      setFocused(false);
      onBlur?.(e);
    },
  });

  return (
    <NumberFormatBase
      {...numeric}
      removeFormatting={(text, meta) =>
        // Only text the user typed or pasted (meta is set, more than one
        // character changed) is read with the "." / "," rule. Text the
        // library formatted itself is parsed as is.
        numeric.removeFormatting!(
          meta && meta.to.end - meta.to.start > 1
            ? readMoneyText(text, fmt, decimalScale)
            : text,
          meta,
        )
      }
    />
  );
}
