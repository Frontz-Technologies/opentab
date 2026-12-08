import Link from "next/link";
import { ChevronRight, type LucideIcon } from "lucide-react";

interface IntegrationCardProps {
  icon: LucideIcon;
  name: string;
  description: string;
  href: string;
  status: "connected" | "not_configured";
  statusLabels: { connected: string; notConfigured: string };
}

/** Put it in an `@container`: in a narrow one the status moves below the text. */
export function IntegrationCard({
  icon: Icon,
  name,
  description,
  href,
  status,
  statusLabels,
}: IntegrationCardProps) {
  return (
    <Link
      href={href}
      className="group grid grid-cols-[auto_minmax(0,1fr)_auto] @lg:flex items-center gap-x-4 gap-y-2 p-5 rounded-xl bg-surface-container hover:bg-surface-container-high transition-colors duration-200"
    >
      <div className="flex-shrink-0 size-10 rounded-lg bg-surface-container-high flex items-center justify-center">
        <Icon className="h-[22px] w-[22px] text-on-surface-variant" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-label text-sm font-semibold text-on-surface">
          {name}
        </p>
        <p className="text-xs text-on-surface-variant">{description}</p>
      </div>
      <span
        className={`col-start-2 row-start-2 justify-self-start flex-shrink-0 font-label text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full ${
          status === "connected"
            ? "bg-primary-container/20 text-primary"
            : "bg-surface-container-highest text-on-surface-variant"
        }`}
      >
        {status === "connected"
          ? statusLabels.connected
          : statusLabels.notConfigured}
      </span>
      <ChevronRight className="col-start-3 row-start-1 flex-shrink-0 h-[18px] w-[18px] text-on-surface-variant group-hover:translate-x-0.5 transition-transform duration-200" />
    </Link>
  );
}
