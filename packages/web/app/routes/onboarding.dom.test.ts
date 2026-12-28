// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import Onboarding from "./onboarding";

it("refreshes the saved step on Back from an app, without replaying a form submission", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const loader = vi.fn(() => ({ step: "apps", apps: [] }));
  const action = vi.fn();
  const router = createMemoryRouter(
    [{ id: "setup", path: "/", Component: Onboarding, loader, action }],
    { hydrationData: { loaderData: { setup: { step: "agent" } } } },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(RouterProvider, { router })));
    const show = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    show(false);
    expect(container.textContent).toContain("Connect your agent");
    expect(loader).not.toHaveBeenCalled();
    await act(async () => {
      show(true);
    });
    expect(container.textContent).toContain("Connect your apps");
    expect(loader).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    router.dispose();
    vi.unstubAllGlobals();
  }
});
