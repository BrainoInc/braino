// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { AppConnectionPage, AppConnections, OAuthProviders, type SetupApp } from "../index.js";

const slack = {
  app: "Slack",
  provider: "slack",
  connected: false,
  fills: ["Slack workspace"],
  way: {
    kind: "keys" as const,
    collectionId: "c1",
    fields: [{ name: "secret:credential", secret: true, required: true, label: "Slack bot token" }],
  },
} satisfies SetupApp;

async function mount(node: React.ReactNode) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(node));
  return { container, unmount: () => act(async () => root.unmount()) };
}

it("offers Braino's connection first and the person's own Slack app second", async () => {
  const { container, unmount } = await mount(
    <OAuthProviders value={["slack"]}>
      <AppConnectionPage app={slack} back="/collections/connect" />
    </OAuthProviders>,
  );
  try {
    const radios = [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(container.querySelector('input[name="oauth"]')?.getAttribute("value")).toBe("slack");
    expect(container.querySelector("input[type=password]")).toBeNull();
    expect(container.querySelector("button[type=submit]")?.textContent).toBe("Continue to Slack");

    await act(async () => radios[1]?.click());
    expect(container.textContent).toContain("Use your own Slack app");
    expect(container.querySelector('input[name="oauth"]')).toBeNull();
    expect(container.querySelector('input[name="secret:credential"]')).toBeTruthy();
    expect(container.querySelector("details")?.open).toBe(true);
    expect(container.querySelector('input[name="collectionId"]')?.getAttribute("value")).toBe("c1");
    expect(container.querySelector("button[type=submit]")?.textContent).toBe("Connect and import");
  } finally {
    await unmount();
  }
});

it("shows only the credentials form where Braino's connection is not offered", async () => {
  const { container, unmount } = await mount(
    <AppConnectionPage app={slack} back="/onboarding" failure={{ failed: "c1", runtime: false }} />,
  );
  try {
    expect(container.querySelector("input[type=radio]")).toBeNull();
    expect(container.querySelector("input[type=password]")).toBeTruthy();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("couldn't be connected");
    expect(container.querySelector('a[href="/onboarding"]')?.textContent).toBe("Cancel");
  } finally {
    await unmount();
  }
});

it("opens the credentials form after a failed attempt even when Braino's connection is offered", async () => {
  const { container, unmount } = await mount(
    <OAuthProviders value={["slack"]}>
      <AppConnectionPage app={slack} back="/" failure={{ failed: "c1", runtime: false }} />
    </OAuthProviders>,
  );
  try {
    expect(container.querySelector("input[type=password]")).toBeTruthy();
  } finally {
    await unmount();
  }
});

it("links an app's row to its own page instead of opening a form in the row", async () => {
  const { container, unmount } = await mount(
    <OAuthProviders value={["slack"]}>
      <AppConnections
        apps={[slack]}
        githubHref="/github"
        next={null}
        connectHref={(id) => `/collections/connect/${id}`}
      />
    </OAuthProviders>,
  );
  try {
    const link = container.querySelector('a[href="/collections/connect/c1"]');
    expect(link?.textContent).toBe("Connect Slack");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
  } finally {
    await unmount();
  }
});
