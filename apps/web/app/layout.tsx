import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { cookies } from "next/headers";
import {
  Manrope,
  Inter,
  Space_Grotesk,
  JetBrains_Mono,
  Geist,
} from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import "./globals.css";
import { cn } from "@/lib/utils";
import { InsecureConnectionBanner } from "@/components/layout/insecure-connection-banner";
import { HydrationMarker } from "@/components/layout/hydration-marker";
import { getUserPreferences } from "@/lib/actions/user-preferences";
import {
  resolveTheme,
  THEME_COOKIE_NAME,
  THEME_PRE_HYDRATION_SCRIPT,
  type ThemePreference,
} from "@/lib/theme";

// Geist and Space Grotesk lack Greek, and JetBrains Mono loads its Greek file
// only on use. next/font's Arial fallback face has no unicode-range, so Greek
// would draw in Arial. adjustFontFallback: false drops it; globals.css puts
// Inter next. Latin text may shift on font swap.
const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  adjustFontFallback: false,
});

const manrope = Manrope({
  subsets: ["latin", "greek"],
  variable: "--font-headline",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin", "greek"],
  variable: "--font-body",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  adjustFontFallback: false,
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  adjustFontFallback: false,
  display: "swap",
});

// viewport-fit=cover makes env(safe-area-inset-*) real on notched iPhones.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "OpenTab: Keep tabs on your business",
  description: "AI-native financial platform for freelancers and startups.",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  const messages = await getMessages();

  // Theme: DB for authenticated users, cookie otherwise. Inline pre-hydration
  // Script fixes the `system` class before paint.
  const cookieStore = await cookies();
  const cookiePref = cookieStore.get(THEME_COOKIE_NAME)?.value as
    ThemePreference | undefined;
  let pref: ThemePreference = cookiePref ?? "dark";
  try {
    const userPref = await getUserPreferences();
    if (userPref.ok && userPref.data?.theme) {
      pref = userPref.data.theme as ThemePreference;
    }
  } catch {
    // unauthenticated or DB unavailable — cookie fallback stands
  }
  // For `system`, omit the class server-side; the inline script sets it.
  // Stamping it would fight the client's optimistic flip after Server Actions.
  // `dark`/`light` are stamped authoritatively.
  const isDark = pref !== "system" && resolveTheme(pref, false) === "dark";

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={cn(
        isDark && "dark",
        manrope.variable,
        inter.variable,
        spaceGrotesk.variable,
        jetbrainsMono.variable,
        "font-sans",
        geist.variable,
      )}
    >
      <head>
        <Script id="theme-init" strategy="beforeInteractive">
          {THEME_PRE_HYDRATION_SCRIPT}
        </Script>
      </head>
      <body className="font-body antialiased bg-surface-dim text-on-surface">
        <NextIntlClientProvider messages={messages}>
          <HydrationMarker />
          <InsecureConnectionBanner />
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
