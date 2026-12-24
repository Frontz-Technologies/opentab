"use client";

import { format, parseISO } from "date-fns";
import { DatePicker } from "@/components/ui/date-picker";

/**
 * A date as `yyyy-MM-dd` text, with the message under it when it is wrong. The
 * message is tied to the picker, so a screen reader reads it with the field.
 */
export function DateField({
  value,
  onChange,
  label,
  error,
  errorId,
  name,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  error?: string;
  errorId: string;
  name?: string;
}) {
  return (
    <>
      <DatePicker
        value={value ? parseISO(value) : undefined}
        onChange={(d) => onChange(d ? format(d, "yyyy-MM-dd") : "")}
        name={name}
        ariaLabel={label}
        invalid={!!error}
        ariaDescribedBy={errorId}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </>
  );
}
