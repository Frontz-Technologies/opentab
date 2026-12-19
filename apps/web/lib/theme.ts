export type ThemePreference = "dark" | "light" | "system";
export type EffectiveTheme = "dark" | "light";

/**
 * Resolves a stored preference to an effective theme; "system" follows
 * osPrefersDark.
 */
export function resolveTheme(
  pref: ThemePreference | string | null | undefined,
  osPrefersDark: boolean,
): EffectiveTheme {
  if (pref === "light") return "light";
  if (pref === "system") return osPrefersDark ? "dark" : "light";
  // default (including null/undefined/unknown) is dark — the brand default
  return "dark";
}

/**
 * Sets the dark class pre-hydration to avoid FOUC on unauthenticated routes.
 * The ot_theme cookie is a best-effort echo of the DB preference.
 */
export const THEME_PRE_HYDRATION_SCRIPT = `(function(){try{var m=document.cookie.match(/(?:^|; )ot_theme=([^;]+)/);var pref=m?m[1]:"dark";var osDark=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;var dark=pref==="dark"||(pref==="system"&&osDark);var c=document.documentElement.classList;if(dark){c.add("dark");}else{c.remove("dark");}}catch(e){document.documentElement.classList.add("dark");}})();`;

export const THEME_COOKIE_NAME = "ot_theme";
