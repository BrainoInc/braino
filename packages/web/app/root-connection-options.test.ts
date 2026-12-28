import { AppConnectionPage, OAuthProviders, type SetupApp } from "@braino/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const { enabledProviders } = vi.hoisted(() => ({
  enabledProviders: vi.fn(async () => ["slack"]),
}));
vi.mock("~/lib/integration-oauth.server", () => ({ enabledProviders }));
vi.mock("~/lib/page-access.server", () => ({
  pageAccessContext: {},
  pageAccess: vi.fn(async () => ({
    initialized: true,
    user: null,
    isOwner: true,
    modelsReady: true,
    onboarding: false,
    origin: "https://acme.braino.space",
  })),
}));

import { connectionScreen } from "~/lib/connection-screen";
import { loader } from "./root";

const slack = {
  app: "Slack",
  provider: "slack",
  connected: false,
  fills: ["Slack workspace"],
  way: {
    kind: "keys" as const,
    collectionId: "collection_1",
    fields: [{ name: "secret:credential", secret: true, required: true, label: "Slack bot token" }],
  },
} satisfies SetupApp;

it("counts an app's connection page among the pages that offer Braino's connection", () => {
  expect(connectionScreen("/collections/connect")).toBe(true);
  expect(connectionScreen("/collections/connect/collection_1")).toBe(true);
  expect(connectionScreen("/collections/connect/collection_1/")).toBe(true);
  expect(connectionScreen("/collections/connect/collection_1/more")).toBe(false);
  expect(connectionScreen("/collections")).toBe(false);
});

// Regression: the root loader skipped provider discovery on this page, so the
// owner saw only the bot token form.
it("offers both ways to connect Slack, Braino's first, when the gateway covers it", async () => {
  const data = await loader({
    request: new Request("https://acme.braino.space/collections/connect/collection_1"),
  });
  expect(enabledProviders).toHaveBeenCalledWith("https://acme.braino.space");
  expect(data.oauth).toEqual(["slack"]);

  const html = renderToStaticMarkup(
    createElement(
      OAuthProviders,
      { value: data.oauth },
      createElement(AppConnectionPage, { app: slack, back: "/collections/connect" }),
    ),
  );
  const radios = html.match(/<input type="radio"[^>]*>/g) ?? [];
  expect(radios).toHaveLength(2);
  expect(radios[0]).toContain("checked");
  expect(radios[1]).not.toContain("checked");
  expect(html).toContain("Use Braino&#x27;s connection");
  expect(html).toContain("Use your own Slack app");
  expect(html).toContain('name="oauth" value="slack"');
  expect(html).not.toContain('type="password"');
});

it("does not ask the gateway on a page that offers no connection", async () => {
  enabledProviders.mockClear();
  const data = await loader({ request: new Request("https://acme.braino.space/collections") });
  expect(data.oauth).toEqual([]);
  expect(enabledProviders).not.toHaveBeenCalled();
});
