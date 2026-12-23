// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { AppConnections, OAuthProviders } from "../index.js";
it.each([
  ["slack", "Slack"],
  ["notion", "Notion"],
  ["google_drive", "Google Drive"],
  ["linear", "Linear"],
  ["jira", "Jira"],
  ["github_source", "GitHub issues and discussions"],
  ["confluence", "Confluence"],
])("offers %s consent before manual secrets", async (provider, app) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const plugin = ["jira", "linear", "confluence", "github_source"].includes(provider);
  await act(async () =>
    root.render(
      <OAuthProviders value={[provider]}>
        <AppConnections
          githubHref="/github"
          next={null}
          apps={[
            {
              app,
              connected: false,
              provider: plugin ? undefined : provider,
              fills: [app],
              way: {
                kind: "keys",
                collectionId: "c",
                pluginId: plugin ? `braino.${provider.replace("_", "-")}` : undefined,
                fields: [{ name: "secret:credential", secret: true, required: true, label: "Key" }],
              },
            },
          ]}
        />
      </OAuthProviders>,
    ),
  );
  try {
    await act(async () => container.querySelector("button")?.click());
    expect(container.querySelector('input[name="oauth"]')?.getAttribute("value")).toBe(provider);
    expect(container.querySelector("[type=password]")).toBeNull();
    const manual = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("manually"),
    );
    await act(async () => manual?.click());
    expect(container.querySelector("input[type=password]")).toBeTruthy();
    expect(container.querySelector('input[name="oauth"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
