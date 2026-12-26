import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { expect, it } from "vitest";
import Onboarding from "./onboarding";

it("keeps setup aligned with the wide page on each step", () => {
  for (const step of [
    "agent",
    "audience",
    "communication",
    "uses",
    "collections",
    "apps",
    "invite",
  ]) {
    const router = createMemoryRouter([{ path: "/", id: "setup", Component: Onboarding }], {
      hydrationData: {
        loaderData: {
          setup: { step, personal: false, collections: [], included: [], selected: [], apps: [] },
        },
      },
    });
    try {
      const html = renderToStaticMarkup(createElement(RouterProvider, { router }));
      expect(html, step).toMatch(/^<main class="[^"]*max-w-6xl px-6/);
      if (step === "agent") {
        expect(html).toContain("Connect your agent");
        expect(html).toContain("Set up manually");
        expect(html).toContain("which tools you use and how you use them");
        for (const run of ["local", "cloud", "personal", "manual"])
          expect(html).toContain(`value="${run}"`);
      }
    } finally {
      router.dispose();
    }
  }
});
