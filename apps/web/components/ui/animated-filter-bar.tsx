"use client";

import { cn } from "@/lib/utils";
import Link from "next/link";
import { Lock } from "lucide-react";

interface FilterItem<T extends string = string> {
  value: T;
  label: string;
  /** When set, the item renders as a `<Link>` instead of a `<button>`. */
  href?: string;
  /** When true, the item renders disabled (no link / button). */
  disabled?: boolean;
}

interface AnimatedFilterBarProps<T extends string = string> {
  items: FilterItem<T>[];
  value: T;
  onValueChange?: (value: T) => void;
  className?: string;
}

export function AnimatedFilterBar<T extends string = string>({
  items,
  value,
  onValueChange,
  className,
}: AnimatedFilterBarProps<T>) {
  return (
    <div
      className={cn(
        "relative [anchor-scope:--pill] inline-flex w-fit items-center gap-0.5 rounded-full bg-surface-container p-1 overflow-x-auto max-w-full whitespace-nowrap [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {items.map((item) => {
        const isActive = value === item.value;
        const baseClasses = cn(
          "relative z-10 inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 font-label text-sm transition-colors duration-200 whitespace-nowrap",
          item.disabled
            ? "text-on-surface/30 cursor-not-allowed pointer-events-none"
            : isActive
              ? // The background is for browsers without anchor positioning.
                "text-on-surface [anchor-name:--pill] not-supports-[anchor-scope:--pill]:bg-surface-container-high"
              : "text-on-surface-variant hover:text-on-surface/80",
        );

        const content = (
          <>
            {item.label}
            {item.disabled && (
              <Lock className="h-3 w-3 opacity-70" aria-hidden="true" />
            )}
          </>
        );

        if (item.href && !item.disabled) {
          return (
            <Link
              key={item.value}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={cn(baseClasses, "cursor-pointer")}
            >
              {content}
            </Link>
          );
        }

        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={isActive}
            disabled={item.disabled}
            onClick={
              onValueChange && !item.disabled
                ? () => onValueChange(item.value)
                : undefined
            }
            className={cn(baseClasses, !item.disabled && "cursor-pointer")}
          >
            {content}
          </button>
        );
      })}
      {/* One pill, placed on the active item by CSS: it slides when that moves. */}
      {items.some((item) => item.value === value && !item.disabled) && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[anchor(top)] left-[anchor(left)] h-[anchor-size(height)] w-[anchor-size(width)] rounded-full bg-surface-container-high shadow-sm transition-[left,top,width] duration-200 ease-out [position-anchor:--pill] motion-reduce:transition-none"
        />
      )}
    </div>
  );
}
