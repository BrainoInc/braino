import { describe, expect, it } from "vitest";
import { themeCookie, themeFromCookies } from "./theme";

describe("workspace theme", () => {
  it("follows the computer until a valid theme is saved", () => {
    expect(themeFromCookies(null)).toBe("auto");
    expect(themeFromCookies("")).toBe("auto");
    expect(themeFromCookies("another=value; braino_theme=dark")).toBe("dark");
    expect(themeFromCookies("braino_theme=unsupported")).toBe("auto");
  });

  it("persists a selection for every page", () => {
    expect(themeCookie("light")).toBe("braino_theme=light; Path=/; Max-Age=31536000; SameSite=Lax");
  });
});
