// @vitest-environment happy-dom
import { StrictMode, act, createElement } from "react";
import { type Root, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import Home from "./_index";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function hydrate(hash: string, refused = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", `/${hash}`);
  const router = createMemoryRouter([{ id: "home", path: "/", Component: Home }], {
    hydrationData: {
      loaderData: { home: { screen: "setup", managed: true, central: true, modelsToChoose: 0 } },
      actionData: refused
        ? { home: { tokenRefused: true, error: "Setup token is incorrect." } }
        : null,
    },
  });
  const page = createElement(StrictMode, null, createElement(RouterProvider, { router }));
  const container = document.createElement("div");
  container.innerHTML = renderToString(page);
  expect(container.querySelector('[name="setup_token"]')).toBeNull();
  let root: Root;
  await act(async () => {
    root = hydrateRoot(container, page);
  });
  return {
    container,
    close: () => {
      act(() => root.unmount());
      router.dispose();
    },
  };
}

it("uses the Console link privately for either sign-in method and clears the fragment", async () => {
  const { container, close } = await hydrate("#setup=test-secret&workspace_handle=acme");
  try {
    expect(window.location.hash).toBe("");
    expect(container.querySelector("form")?.getAttribute("action")).toBe("/sign-in/braino");
    expect(container.querySelector<HTMLInputElement>('[name="workspace_handle"]')?.value).toBe(
      "acme",
    );
    const token = () => container.querySelector<HTMLInputElement>('[name="setup_token"]');
    expect(token()?.type).toBe("hidden");
    expect(token()?.value).toBe("test-secret");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[type="button"]')?.click(),
    );
    expect(container.querySelector('[name="password"]')).not.toBeNull();
    expect(token()?.type).toBe("hidden");
    expect(token()?.value).toBe("test-secret");
  } finally {
    close();
  }
});

it.each(["", "#setup=", "#setup=refused"])(
  "directs the owner back to the Console for a missing or refused link (%s)",
  async (hash) => {
    const { container, close } = await hydrate(hash, hash === "#setup=refused");
    try {
      expect(container.querySelector("form")).toBeNull();
      expect(container.textContent).not.toContain("Setup token");
      expect(container.querySelector('a[href="https://console.braino.dev/"]')).not.toBeNull();
    } finally {
      close();
    }
  },
);
