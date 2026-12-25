"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  BarChart3,
  ClipboardCheck,
  Inbox,
  FileText,
  FolderArchive,
  MoreHorizontal,
  Package,
  Settings,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { Sheet, SheetTrigger, SheetContent } from "@/components/ui/sheet";

type MoreItem =
  | { icon: LucideIcon; labelKey: string; href: string }
  | { icon: LucideIcon; literalLabel: string; href: string }
  | { icon: LucideIcon; approvals: number; href: string };

const baseItems: MoreItem[] = [
  { icon: Inbox, labelKey: "inbox", href: "/inbox" },
  { icon: Package, labelKey: "products", href: "/products" },
  { icon: Undo2, labelKey: "creditNotes", href: "/credit-notes" },
  { icon: FileText, labelKey: "quotes", href: "/quotes" },
  { icon: BarChart3, labelKey: "reports", href: "/reports" },
  { icon: FolderArchive, labelKey: "accountant", href: "/accountant" },
  { icon: Settings, labelKey: "settings", href: "/settings" },
];

export function MobileMoreSheet({ approvals = 0 }: { approvals?: number }) {
  const pathname = usePathname();
  const t = useTranslations("nav");
  const [open, setOpen] = useState(false);

  const items: MoreItem[] =
    approvals > 0
      ? [{ icon: ClipboardCheck, approvals, href: "/approvals" }, ...baseItems]
      : baseItems;

  const isActive = items.some(
    (item) => pathname === item.href || pathname.startsWith(item.href + "/"),
  );

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-1 transition-colors ${
          isActive
            ? "text-primary"
            : "text-on-surface/40 hover:text-on-surface/70"
        }`}
      >
        <MoreHorizontal className="h-[22px] w-[22px]" />
        <span
          className={`font-label text-[10px] max-[359px]:text-[9px] max-[359px]:tracking-tight uppercase tracking-wider leading-none ${
            isActive ? "font-bold" : ""
          }`}
        >
          {t("more")}
        </span>
      </SheetTrigger>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="bg-surface-container/70 backdrop-blur-[24px] border-t border-outline-variant/15 rounded-t-2xl p-4 pb-8"
      >
        <div className="flex flex-col gap-1">
          {items.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(item.href + "/");
            const label =
              "labelKey" in item
                ? t(item.labelKey)
                : "approvals" in item
                  ? t("approvalsCount", { count: item.approvals })
                  : item.literalLabel;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setOpen(false)}
                className={`flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${
                  active
                    ? "text-primary bg-surface-container-high/50"
                    : "text-on-surface/60 hover:text-on-surface hover:bg-surface-container-high/30"
                }`}
              >
                <Icon className="h-[22px] w-[22px]" />
                <span className="font-label text-sm">{label}</span>
              </Link>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}
