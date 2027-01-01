"use client";

import { createContext, useContext } from "react";
import { toUserDateFormat } from "@/lib/user-format";
import type { NumberFormat } from "@/lib/validation/money";

const Ctx = createContext<NumberFormat>("eu");
const DateCtx = createContext(toUserDateFormat(null));

export function NumberFormatProvider({
  value,
  dateFormat,
  children,
}: {
  value: NumberFormat;
  dateFormat?: string;
  children: React.ReactNode;
}) {
  return (
    <Ctx.Provider value={value}>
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
