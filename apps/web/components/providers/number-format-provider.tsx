"use client";

import { createContext, useContext } from "react";
import { toUserDateFormat } from "@/lib/user-format";
import { NUMBER_FORMATS, type NumberFormat } from "@/lib/validation/money";

const Ctx = createContext<NumberFormat>("eu");
const DateCtx = createContext(toUserDateFormat(null));

function isValid(v: unknown): v is NumberFormat {
  return (
    typeof v === "string" && (NUMBER_FORMATS as readonly string[]).includes(v)
  );
}

/** The formats the user saved: numbers, and dates for the texts built in the browser. */
export function NumberFormatProvider({
  value,
  dateFormat,
  children,
}: {
  value: NumberFormat | string | undefined;
  dateFormat?: string;
  children: React.ReactNode;
}) {
  // Invalid stored values (legacy "european"/"american" strings) fall back to
  // "eu" rather than crashing the form.
  const safe: NumberFormat = isValid(value) ? value : "eu";
  return (
    <Ctx.Provider value={safe}>
      <DateCtx.Provider value={toUserDateFormat(dateFormat)}>
        {children}
      </DateCtx.Provider>
    </Ctx.Provider>
  );
}

export function useDateFormat() {
  return useContext(DateCtx);
}

export function useNumberFormat(): NumberFormat {
  return useContext(Ctx);
}
