import { SettingsNav } from "@/components/settings/settings-nav";
import { SettingsMobileLayout } from "@/components/settings/settings-mobile-layout";

export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="px-6 py-6">
      <div className="md:flex md:gap-6 md:max-w-6xl">
        {/* Keep the desktop sidebar itself as the flex item. */}
        <div className="hidden md:contents">
          <SettingsNav />
        </div>
        <SettingsMobileLayout />
        <div className="min-w-0 flex-1 max-md:[&>header]:hidden">
          {children}
        </div>
      </div>
    </div>
  );
}
