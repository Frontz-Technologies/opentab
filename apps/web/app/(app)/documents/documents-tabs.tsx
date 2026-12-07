import { getTranslations } from "next-intl/server";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";

interface DocumentsTabsProps {
  active: "all" | "todo";
  todoCount: number;
  /** Date range to carry over when switching tab. */
  from?: string;
  to?: string;
}

export async function DocumentsTabs({
  active,
  todoCount,
  from,
  to,
}: DocumentsTabsProps) {
  const t = await getTranslations("documents.tabs");
  const href = (tab: string) => {
    const params = new URLSearchParams({ tab });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return `/documents?${params.toString()}`;
  };
  const items = [
    { value: "all" as const, label: t("all"), href: href("all") },
    {
      value: "todo" as const,
      label: `${t("todo")} (${todoCount})`,
      href: href("todo"),
    },
  ];
  return (
    <div className="mb-6">
      <AnimatedFilterBar items={items} value={active} />
    </div>
  );
}
