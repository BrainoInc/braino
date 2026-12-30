// @vitest-environment happy-dom
import { StrictMode, act, createElement } from "react";
import { type Root, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import Home from "./_index";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function hydrate(hash: string, refused = false, central = true, managed = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", `/${hash}`);
  const router = createMemoryRouter([{ id: "home", path: "/", Component: Home }], {
    hydrationData: {
      loaderData: { home: { screen: "setup", managed, central, modelsToChoose: 0 } },
      actionData: refused
        ? { home: { tokenRefused: true, error: "Setup token is incorrect." } }
        : null,
    },
  });
  const page = createElement(StrictMode, null, createElement(RouterProvider, { router }));
  const container = document.createElement("div");
  container.innerHTML = renderToString(page);
  if (managed) expect(container.querySelector("form,button")).toBeNull();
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
      expect(container.querySelector('a[href="https://console.braino.xyz/"]')).not.toBeNull();
    } finally {
      close();
    }
  },
);

const readyLink =
  "#setup=test-secret&workspace_handle=acme&workspace_name=Acme+Team&owner_email=ignored";

it("hands a complete managed setup link to Accounts once without showing setup", async () => {
  const posts: HTMLFormElement[] = [];
  vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (
    this: HTMLFormElement,
  ) {
    expect(window.location.hash).toBe("");
    posts.push(this);
  });
  const { container, close } = await hydrate(readyLink);
  try {
    expect(posts).toHaveLength(1);
    const form = posts[0] as HTMLFormElement;
    expect(form.getAttribute("action")).toBe("/sign-in/braino");
    expect(form.method).toBe("post");
    expect(form.hidden).toBe(true);
    expect(Object.fromEntries(new FormData(form))).toEqual({
      setup_token: "test-secret",
      workspace_handle: "acme",
      workspace_name: "Acme Team",
    });
    expect(container.querySelector("button, input:not([type=hidden])")).toBeNull();
    expect(container.textContent).not.toContain("Create your Braino");
  } finally {
    close();
  }
});

it.each([
  [readyLink, true, false, true],
  [readyLink, false, false, true],
  [readyLink, false, true, false],
  ["#setup=test-secret&workspace_name=Acme", false, true, true],
  ["#setup=test-secret&workspace_name=Acme&workspace_handle=bad%20handle", false, true, true],
] as const)(
  "does not auto-submit an ineligible setup link %s (%s, %s, %s)",
  async (hash, refused, central, managed) => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => {});
    const { container, close } = await hydrate(hash, refused, central, managed);
    try {
      expect(submit).not.toHaveBeenCalled();
      expect(window.location.hash).toBe("");
      expect(container.querySelector("main")?.classList.contains("max-w-md")).toBe(true);
      if (refused) expect(container.querySelector("form")).toBeNull();
      else expect(container.querySelector('input[name="workspace_name"]')).not.toBeNull();
    } finally {
      close();
    }
  },
);

it("offers faster sign-in on the workspace without blocking access and remembers dismissal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { PasskeyOffer } = await import("../components/passkey-offer");
  const container = document.createElement("div");
  const page = createElement(PasskeyOffer, {
    userId: "returning",
    url: "https://accounts.braino.dev/secure-account?change=passkey",
  });
  container.innerHTML = renderToString(page);
  let root!: Root;
  await act(async () => {
    root = hydrateRoot(container, page);
  });
  expect(container.textContent).toContain("Sign in faster next time");
  expect(container.querySelector("a")?.getAttribute("href")).toBe(
    "https://accounts.braino.dev/secure-account?change=passkey",
  );
  await act(async () => container.querySelector("button")?.click());
  expect(container.textContent).toBe("");
  act(() => root.unmount());
  await act(async () => {
    root = hydrateRoot(container, page);
  });
  expect(container.textContent).toBe("");
  act(() => root.unmount());
});
