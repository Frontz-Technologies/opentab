"use client";

import * as React from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";

import { cn } from "@/lib/utils";

type ItemProps = { value: string; children?: React.ReactNode };

// The trigger shows an item's label before the list is ever mounted, so the
// labels are read from the SelectItem elements. Items must be written inline.
function itemsIn(
  node: React.ReactNode,
): { value: string; label: React.ReactNode }[] {
  return React.Children.toArray(node).flatMap((child) => {
    if (!React.isValidElement<ItemProps>(child)) return [];
    const { value, children } = child.props;
    return child.type === SelectItem
      ? [{ value, label: children }]
      : itemsIn(children);
  });
}

function Select({
  value,
  onValueChange,
  children,
  ...props
}: Omit<SelectPrimitive.Root.Props<string>, "value" | "onValueChange"> & {
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <SelectPrimitive.Root
      items={itemsIn(children)}
      // null, not undefined: an empty field stays controlled.
      value={value ?? null}
      onValueChange={(next) => {
        if (next !== null) onValueChange?.(next);
      }}
      {...props}
    >
      {children}
    </SelectPrimitive.Root>
  );
}

function SelectValue(props: SelectPrimitive.Value.Props) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

function SelectTrigger({
  className,
  children,
  ...props
}: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "flex h-8 w-fit items-center justify-between gap-1.5 rounded-lg bg-surface-container-lowest py-2 pl-2.5 pr-3 text-sm text-on-surface whitespace-nowrap transition-colors outline-none select-none focus-visible:bg-surface-container-low focus-visible:ring-2 focus-visible:ring-primary/50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-destructive/30 data-placeholder:text-on-surface-variant [&>span]:line-clamp-1 [&>span]:flex [&>span]:items-center [&>span]:gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon className="size-4 text-on-surface-variant" />
    </SelectPrimitive.Trigger>
  );
}

// 24px high and drawn over the list, hence scroll-py-6 on the list.
const scrollArrowClass =
  "z-10 flex w-full cursor-default items-center justify-center bg-popover py-1";

function SelectContent({
  className,
  children,
  ...props
}: SelectPrimitive.Popup.Props) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        alignItemWithTrigger={false}
        align="start"
        sideOffset={4}
        className="isolate z-50"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            "min-w-(--anchor-width) origin-(--transform-origin) rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        >
          <SelectPrimitive.ScrollUpArrow
            className={cn(scrollArrowClass, "top-0")}
          >
            <ChevronUpIcon className="size-4" />
          </SelectPrimitive.ScrollUpArrow>
          <SelectPrimitive.List className="max-h-(--available-height) scroll-py-6 overflow-y-auto p-1">
            {children}
          </SelectPrimitive.List>
          <SelectPrimitive.ScrollDownArrow
            className={cn(scrollArrowClass, "bottom-0")}
          >
            <ChevronDownIcon className="size-4" />
          </SelectPrimitive.ScrollDownArrow>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props & ItemProps) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-surface-container-high data-highlighted:text-on-surface data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemIndicator className="absolute right-2 flex size-4 items-center justify-center">
        <CheckIcon className="size-4" />
      </SelectPrimitive.ItemIndicator>
      <SelectPrimitive.ItemText className="flex items-center gap-2">
        {children}
      </SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue };
