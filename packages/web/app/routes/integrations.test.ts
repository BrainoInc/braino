import { OAuthProviders } from "@braino/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectConnector: vi.fn(),
  getCurrentUser: vi.fn(),
  getSingleWorkspaceState: vi.fn(),
  syncConnectorConnection: vi.fn(),
}));

vi.mock("@braino/connector-plugins", () => ({
  connectorPlugin: () => ({ adapter: { provider: "slack" }, label: "Slack" }),
}));
vi.mock("@braino/db", () => ({
  withClient: (operation: (client: object) => unknown) => operation({}),
}));
vi.mock("@braino/host", () => ({
  connectConnector: mocks.connectConnector,
  createIncomingWebhook: vi.fn(),
  disconnectConnector: vi.fn(),
  getSingleWorkspaceState: mocks.getSingleWorkspaceState,
  listConnectorConnections: vi.fn(),
  listGithubConnections: vi.fn(),
  listIncomingWebhooks: vi.fn(),
  listPluginInstallations: vi.fn(),
  revokeIncomingWebhook: vi.fn(),
  syncConnectorConnection: mocks.syncConnectorConnection,
}));
vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("~/locales/catalog", () => ({
  metaTranslator: vi.fn(),
  requestTranslator: async () => (message: string) => message,
}));

import IntegrationsPage, { action } from "./integrations";

it("shows the matching credential instructions for each manual import in Sources", () => {
  const sources = {
    workspace: { handle: "demo" },
    publicHost: "https://demo.example",
    collections: [],
    connectorConnections: [],
    githubConnections: [],
    webhooks: [],
  };
  const router = createMemoryRouter([{ id: "sources", path: "/", Component: IntegrationsPage }], {
    hydrationData: { loaderData: { sources } },
  });
  try {
    const html = renderToStaticMarkup(createElement(RouterProvider, { router }));
    expect(html).toContain('name="bot_token"');
    expect(html).toContain("How to get a Slack bot token");
    expect(html).toContain("https://api.slack.com/apps");
    expect(html).toContain("app.notion.com/developers/connections");
    expect(html).toContain("console.cloud.google.com");
    expect(html).toContain("client_email");
    const enabled = renderToStaticMarkup(
      createElement(
        OAuthProviders,
        { value: ["notion", "slack", "google_drive"] },
        createElement(RouterProvider, { router }),
      ),
    );
    for (const name of ["notion_token", "bot_token", "service_account_json"])
      expect(enabled).not.toContain(`name="${name}"`);
    for (const name of ["notion", "slack", "google_drive"])
      expect(enabled).toContain(`name="oauth" value="${name}"`);
  } finally {
    router.dispose();
  }
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("DOCO_ENCRYPTION_KEY", "integration-key-with-more-than-thirty-two-characters");
  mocks.getCurrentUser.mockResolvedValue({ id: "user_owner" });
  mocks.getSingleWorkspaceState.mockResolvedValue({
    initialized: true,
    workspace: { id: "workspace_meta", handle: "meta", name: "Meta" },
  });
  mocks.connectConnector.mockResolvedValue({
    id: "connector_slack",
    sourceName: "Meta Slack",
  });
  mocks.syncConnectorConnection.mockResolvedValue({ created: 12 });
});

describe("built-in connector setup", () => {
  it("encrypts the Slack import token in this Braino instance without using the chat gateway", async () => {
    await action({
      request: new Request("https://meta.braino.dev/integrations", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "connect_slack", bot_token: "xoxb-meta-import" }),
      }),
    });

    expect(mocks.connectConnector).toHaveBeenCalledWith(expect.any(Function), {
      workspaceId: "workspace_meta",
      userId: "user_owner",
      credential: "xoxb-meta-import",
      encryptionKey: "integration-key-with-more-than-thirty-two-characters",
      adapter: { provider: "slack" },
    });
  });
});
