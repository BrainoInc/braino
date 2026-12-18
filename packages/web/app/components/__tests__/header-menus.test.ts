import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LanguageMenu } from "../language-menu";
import { ThemeMenu } from "../theme-menu";

// Both menus render with no router around them, so a page that is not a
// workspace route (the public plugin directory) can carry them too.
describe("header menus", () => {
  it("shows the theme it is given as the chosen one", () => {
    const html = renderToStaticMarkup(createElement(ThemeMenu, { theme: "dark" }));

    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Dark/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Light/);
  });

  it("links each language to the page it is on, keeping the page's query", () => {
    const html = renderToStaticMarkup(
      createElement(LanguageMenu, {
        location: { pathname: "/extensions/installed", search: "?plugin=braino.notion&lang=fr" },
      }),
    );

    expect(html).toContain('href="/extensions/installed?plugin=braino.notion&amp;lang=de"');
    expect(html).toContain('href="/extensions/installed?plugin=braino.notion&amp;lang=ar"');
    expect(html).not.toContain("lang=fr&amp;lang=");
  });
});
