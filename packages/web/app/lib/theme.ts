export const THEMES = ["light", "dark", "auto"] as const;
export type Theme = (typeof THEMES)[number];

const THEME_COOKIE = "braino_theme";

/** The saved theme among a request's cookies, or a page's own `document.cookie`. */
export function themeFromCookies(cookies: string | null): Theme {
  const saved = (cookies ?? "")
    .split(";")
    .map((pair) => pair.trim().split("="))
    .find(([name]) => name === THEME_COOKIE)?.[1];
  return THEMES.find((theme) => theme === saved) ?? "auto";
}

export function themeCookie(theme: Theme): string {
  return `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
