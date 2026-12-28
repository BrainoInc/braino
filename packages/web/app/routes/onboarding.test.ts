import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { expect, it } from "vitest";
import Onboarding, { headers as onboardingHeaders } from "./onboarding";
import { headers as agentHeaders } from "./workspace-agent";

it.each([
  ["onboarding", onboardingHeaders],
  ["agent", agentHeaders],
] as const)("never serves an earlier %s screen from the HTTP cache", (_, headers) => {
  const parentHeaders = new Headers({ "X-Frame-Options": "DENY" });
  const result = headers({ parentHeaders });
  expect(result.get("Cache-Control")).toBe("private, no-store");
  expect(result.get("X-Frame-Options")).toBe("DENY");
});

it("keeps setup aligned with the wide page on each step", () => {
  for (const step of ["agent", "audience", "communication", "collections", "apps", "invite"]) {
    const router = createMemoryRouter([{ path: "/", id: "setup", Component: Onboarding }], {
      hydrationData: {
        loaderData: {
          setup: {
            step,
            workspace: "acme",
            personal: false,
            collections: [],
            included: [],
            selected: [],
            apps: [],
          },
        },
      },
    });
    try {
      const html = renderToStaticMarkup(createElement(RouterProvider, { router }));
      expect(html, step).toMatch(/^<main class="[^"]*max-w-6xl px-6/);
      expect(html).not.toContain("Add tool");
      expect(html).not.toContain("How you work");
      expect(html).not.toContain('name="usage"');
      if (step === "collections" || step === "apps") {
        expect(html, step).toMatch(
          /<footer class="[^"]*justify-end[^"]*">.*Continue.*<\/button>(?:<\/form>)?<\/footer>/,
        );
      }
      if (step === "communication") {
        expect(html).toContain("How does your team communicate?");
        expect(html).toContain('name="communication"');
        expect(html).toMatch(/<div class="[^"]*justify-end[^"]*"><input [^>]*name="from"/);
        expect(html).toMatch(/<button [^>]*order-last[^>]*>Continue/);
        expect(html).toMatch(/<button [^>]*value="skip"[^>]*>Skip/);
      }
      if (step === "agent") {
        expect(html).toContain("Connect your agent");
        expect(html).not.toContain("Set up manually");
        expect(html).not.toContain("skip to choose collections");
        expect(html).toContain("Continue");
        expect(html).toContain("Skip");
        expect(html).toContain("which tools you use and how you use them");
        expect(html).toContain('value="local"');
        expect(html).toContain('value="personal"');
        expect(html).not.toContain('value="cloud"');
      }
    } finally {
      router.dispose();
    }
  }
});
