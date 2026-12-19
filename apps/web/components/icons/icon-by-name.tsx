"use client";

import {
  AlertTriangle,
  Calendar,
  HelpCircle,
  Hourglass,
  Landmark,
  PiggyBank,
  TrendingDown,
  TrendingUp,
  User,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { createLogger } from "@/lib/logging";

// Icons addressable by string across the Server → Client boundary: RSC payloads
// cannot carry component references. Keep alphabetised.
const ICONS: Record<string, LucideIcon> = {
  AlertTriangle,
  Calendar,
  Hourglass,
  Landmark,
  PiggyBank,
  TrendingDown,
  TrendingUp,
  User,
};

const log = createLogger("icons");

interface IconByNameProps {
  name: string;
  className?: string;
}

/** Unknown names render a red HelpCircle placeholder and warn in dev. */
export function IconByName({ name, className }: IconByNameProps) {
  const Icon = ICONS[name];
  if (!Icon) {
    if (process.env.NODE_ENV !== "production") {
      log.warn("no lucide icon registered", { name });
    }
    return (
      <HelpCircle
        data-icon-missing={name}
        className={cn("h-5 w-5 text-destructive", className)}
        aria-label={`Missing icon: ${name}`}
      />
    );
  }
  return <Icon className={cn("h-5 w-5", className)} />;
}
