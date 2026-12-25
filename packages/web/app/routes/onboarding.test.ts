import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { expect, it } from "vitest";
import Onboarding from "./onboarding";

it("keeps setup aligned with the wide page on each step", () => {
  for (const step of ["audience", "communication", "uses", "collections", "apps", "invite"]) {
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
    } finally {
      router.dispose();
    }
  }
});
