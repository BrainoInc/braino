import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SiteHeader } from "../site-header";

vi.mock("~/components/version-pill", () => ({
  VersionPill: () => createElement("span", null, "Private beta test"),
}));

vi.mock("~/components/theme-menu", () => ({
  ThemeMenu: () => createElement("button", { type: "button" }, "Theme"),
}));

vi.mock("~/components/language-menu", () => ({
  LanguageMenu: () => createElement("button", { type: "button" }, "Language"),
}));

const user = {
  id: "user_alice",
  email: "alice@example.com",
  username: "alice",
  name: "Alice Rojas",
  hasSecondFactor: true,
  hasName: true,
};

function render(
  path = "/",
  isOwner = true,
  origin = "https://braino.example.org",
  onboarding = false,
): string {
  const router = createMemoryRouter(
    [{ path: "*", element: createElement(SiteHeader, { user, isOwner, origin, onboarding }) }],
    { initialEntries: [path] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("SiteHeader", () => {
  it("uses the hosted Braino app-bar structure with self-hosted destinations", () => {
    const markup = render();

    expect(markup).toContain("Private beta test");
    expect(markup).toMatch(/<a[^>]*href="\/"[^>]*>Workspace<\/a>/);
    expect(markup).toMatch(/<a[^>]*href="\/collaborators"[^>]*>Collaborators<\/a>/);
    expect(markup).toMatch(/<a[^>]*href="\/agents\/connect"[^>]*>Agent access<\/a>/);
    // Extensions are found on the marketplace alone, which sends installs back
    // to the instance it was opened from.
    expect(markup).toMatch(
      /<a[^>]*href="https:\/\/marketplace\.braino\.dev\/\?workspace=https%3A%2F%2Fbraino\.example\.org"[^>]*>Extensions<\/a>/,
    );
    expect(markup).toMatch(/<a[^>]*href="\/admin"[^>]*>Admin<\/a>/);
    expect(markup).toMatch(
      /<a[^>]*class="[^"]*neu-button[^"]*max-w-48 truncate[^"]*"[^>]*href="\/users\/alice"[^>]*>Alice Rojas<\/a>/,
    );
    expect(markup).not.toContain("@alice");
    expect(markup).toContain(">Sign out</button>");
    expect(markup).not.toContain("Sign out everywhere");
    expect(markup).not.toContain("Search workspace");
    expect(markup).not.toContain(">Times</a>");
  });

  it("keeps sign-out and preferences available without workspace links during setup", () => {
    const html = render("/onboarding", true, undefined, true);
    expect(html).toContain(">Sign out</button>");
    expect(html).toContain("Theme");
    expect(html).toContain("Language");
    expect(html).not.toMatch(
      />Workspace<|>Collaborators<|>Admin<|>Extensions<|>Agent access<|href="\/users/,
    );
  });
  it("sends sign-out from onboarding to the index action even when the root shares its path", async () => {
    const html = render("/onboarding");
    const target = html.match(/<form[^>]*action="([^"]+)"[^>]*><input[^>]*value="signout"/)?.[1];
    expect(target).toBeDefined();
    const signOut = vi.fn(() => null);
    const router = createMemoryRouter(
      [{ path: "/", children: [{ index: true, action: signOut }, { path: "onboarding" }] }],
      { initialEntries: ["/onboarding"] },
    );
    try {
      const formData = new FormData();
      formData.set("intent", "signout");
      await router.navigate(target ?? "", { formMethod: "post", formData });
      expect(signOut).toHaveBeenCalledOnce();
      expect(router.state.errors).toBeNull();
    } finally {
      router.dispose();
    }
  });

  it("keeps navigation in the hosted-style menu until the row has room", () => {
    const markup = render();
    const navClass = markup.match(/<nav class="([^"]*)"/)?.[1] ?? "";
    expect(navClass).toContain("hidden");
    expect(navClass).toContain("xl:flex");
    expect(markup).toContain('aria-label="Open navigation menu"');
    expect(markup).toContain("xl:hidden");
  });

  it("marks only the current top-level destination as active", () => {
    const workspace = render("/");
    const admin = render("/admin");
    expect(workspace).toMatch(/class="[^"]*neu-pressed[^"]*" href="\/"[^>]*>Workspace<\/a>/);
    expect(admin).not.toMatch(/class="[^"]*neu-pressed[^"]*" href="\/"[^>]*>Workspace<\/a>/);
    expect(admin).toMatch(/class="[^"]*neu-pressed[^"]*" href="\/admin"[^>]*>Admin<\/a>/);
  });

  it("leaves out an address the marketplace can't send installs back to", () => {
    expect(render("/", true, "http://localhost:3000")).toMatch(
      /<a[^>]*href="https:\/\/marketplace\.braino\.dev\/"[^>]*>Extensions<\/a>/,
    );
  });

  it("keeps owner-only destinations out of a collaborator's app bar", () => {
    const markup = render("/", false);
    expect(markup).not.toContain("marketplace.braino.dev");
    expect(markup).not.toContain('href="/admin"');
  });
});
