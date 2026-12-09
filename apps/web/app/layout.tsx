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

// Geist and Space Grotesk have no Greek letters, and JetBrains Mono loads its
// Greek file only when a page uses it. next/font's "Fallback" face for each is
// a local Arial copy with no unicode-range, so Greek would draw in Arial before
// Inter. adjustFontFallback: false drops that face and globals.css puts Inter
// next. Cost: Latin text may shift a little when these fonts swap in.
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

  // Resolve theme preference: DB for authenticated users, cookie fallback
  // otherwise. The inline pre-hydration Script below corrects the class for
  // the `system` case before paint, which server rendering cannot know.
  const cookieStore = await cookies();
  const cookiePref = cookieStore.get(THEME_COOKIE_NAME)?.value as
    | ThemePreference
    | undefined;
  let pref: ThemePreference = cookiePref ?? "dark";
  try {
    const userPref = await getUserPreferences();
    if (userPref?.theme) {
      pref = userPref.theme as ThemePreference;
    }
  } catch {
    // unauthenticated or DB unavailable — cookie fallback stands
  }
  // For 'system' preference, omit the class server-side and let the inline
  // pre-hydration script set it based on the actual OS preference. This
  // avoids a reconciliation loop after Server Actions where the server's
  // assumed class keeps overwriting the client-side optimistic flip.
  // For 'dark' / 'light', we can stamp the class authoritatively.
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
