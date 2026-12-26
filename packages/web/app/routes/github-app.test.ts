import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectGithubRepositoryWithPlugin: vi.fn(),
  createPluginGatewayState: vi.fn(),
  finishGithubGatewayMigration: vi.fn(),
  getCurrentUser: vi.fn(),
  getSingleWorkspaceState: vi.fn(),
  getWorkspaceRole: vi.fn(),
  listGithubConnections: vi.fn(),
  offerHookPullRequest: vi.fn(),
  pluginHostConnection: vi.fn(),
  pluginSecretsKey: vi.fn(),
  repositories: vi.fn(),
  pool: { query: vi.fn() },
  resolveWorkspaceGithubPlugin: vi.fn(),
  setGithubPullRequestAudit: vi.fn(),
  syncGithubConnection: vi.fn(),
}));

vi.mock("@braino/db", () => ({
  getPool: () => mocks.pool,
  withClient: (callback: (client: object) => unknown) => callback({}),
}));
vi.mock("@braino/host", () => ({
  GithubConnectionError: class extends Error {},
  connectGithubRepositoryWithPlugin: mocks.connectGithubRepositoryWithPlugin,
  finishGithubGatewayMigration: mocks.finishGithubGatewayMigration,
  getSingleWorkspaceState: mocks.getSingleWorkspaceState,
  getWorkspaceRole: mocks.getWorkspaceRole,
  listGithubConnections: mocks.listGithubConnections,
  resolveWorkspaceGithubPlugin: mocks.resolveWorkspaceGithubPlugin,
  setGithubPullRequestAudit: mocks.setGithubPullRequestAudit,
  syncGithubConnection: mocks.syncGithubConnection,
}));
vi.mock("~/lib/connect-repository.server", () => ({
  offerHookPullRequest: mocks.offerHookPullRequest,
}));
vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("~/lib/model-setup.server", () => ({
  pluginHostConnection: mocks.pluginHostConnection,
  pluginSecretsKey: mocks.pluginSecretsKey,
}));
vi.mock("~/lib/plugin-gateway-state.server", () => ({
  brainoPluginGatewayUrl: () => "https://plugins.braino.dev",
  createPluginGatewayState: mocks.createPluginGatewayState,
}));

import { action, loader } from "./integrations.github-app";

const plugin = {
  installation: { installationId: "plugin_installation_github" },
  repositories: mocks.repositories,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "user_owner", email: "owner@example.com" });
  mocks.getSingleWorkspaceState.mockResolvedValue({
    initialized: true,
    workspace: { id: "workspace_meta", handle: "meta", name: "Meta Braino" },
  });
  mocks.getWorkspaceRole.mockResolvedValue("owner");
  mocks.pluginSecretsKey.mockReturnValue("instance-state-secret");
  mocks.pluginHostConnection.mockReturnValue({ url: "http://plugin-host:8080", apiToken: "x" });
  mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(null);
  mocks.listGithubConnections.mockResolvedValue([]);
  mocks.createPluginGatewayState.mockReturnValue("signed-instance-state");
  mocks.repositories.mockResolvedValue([{ fullName: "BrainoInc/braino", defaultBranch: "main" }]);
  mocks.offerHookPullRequest.mockResolvedValue({ ok: true, pullRequest: null, skipped: [] });
});

describe("Braino GitHub App setup", () => {
  it("leaves merge enforcement to GitHub instead of accepting an enforcement action", async () => {
    mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(plugin);

    const result = await action({
      request: new Request("https://meta.braino.dev/integrations/github-app", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          intent: "enforcement",
          connection_id: "github_connection",
          required: "true",
        }),
      }),
    });

    expect(result).toEqual({ error: "Unsupported action." });
  });

  it("turns the auditor on or off only when the owner asks, without touching GitHub", async () => {
    const post = (intent: string) =>
      action({
        request: new Request("https://meta.braino.dev/integrations/github-app", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ intent, connection_id: "github_connection" }),
        }),
      });

    const on = (await post("audit_on")) as Response;
    expect(on.headers.get("location")).toBe("/integrations/github-app?auditor=on");
    expect(mocks.setGithubPullRequestAudit).toHaveBeenLastCalledWith(expect.any(Function), {
      connectionId: "github_connection",
      workspaceId: "workspace_meta",
      userId: "user_owner",
      enabled: true,
    });

    const off = (await post("audit_off")) as Response;
    expect(off.headers.get("location")).toBe("/integrations/github-app?auditor=off");
    expect(mocks.setGithubPullRequestAudit).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({ enabled: false }),
    );
    expect(mocks.resolveWorkspaceGithubPlugin).not.toHaveBeenCalled();
  });

  it("offers the official App installation without asking for a PAT", async () => {
    const result = await loader({
      request: new Request("https://meta.braino.dev/integrations/github-app"),
    });

    expect(result.installUrl).toBe(
      "https://plugins.braino.dev/v1/providers/github/install?callback_url=" +
        "https%3A%2F%2Fmeta.braino.dev%2Fintegrations%2Fgithub-app%2Fcallback&state=" +
        "signed-instance-state",
    );
    expect(mocks.createPluginGatewayState).toHaveBeenCalledWith(
      { provider: "github", userId: "user_owner", workspaceId: "workspace_meta" },
      "instance-state-secret",
    );
    expect(JSON.stringify(result)).not.toContain("access_token");
  });

  it("offers each repository the App can see that the workspace doesn't bring yet", async () => {
    mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(plugin);
    mocks.repositories.mockResolvedValue(
      ["BrainoInc/braino", "BrainoInc/hosted-braino", "BrainoInc/plugin-gateway"].map(
        (fullName) => ({ fullName, defaultBranch: "main" }),
      ),
    );
    mocks.listGithubConnections.mockResolvedValue([
      { id: "github_braino", repository: "brainoinc/braino", active: true, gatewayConnected: true },
    ]);

    const result = await loader({
      request: new Request("https://meta.braino.dev/integrations/github-app"),
    });

    expect(result.repositories.map((repository) => repository.fullName)).toEqual([
      "BrainoInc/hosted-braino",
      "BrainoInc/plugin-gateway",
    ]);
  });

  it("clears a legacy PAT only after the gateway sync succeeds", async () => {
    mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(plugin);
    mocks.connectGithubRepositoryWithPlugin.mockResolvedValue({
      id: "github_connection",
      repository: "braininc/braino",
    });
    mocks.syncGithubConnection.mockResolvedValue({ created: 1, updated: 2, unchanged: 3 });

    const response = await action({
      request: new Request("https://meta.braino.dev/integrations/github-app", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "connect_repository", repository: "BrainoInc/braino" }),
      }),
    });

    expect(mocks.resolveWorkspaceGithubPlugin).toHaveBeenCalledWith(mocks.pool, expect.anything());
    expect(mocks.syncGithubConnection).toHaveBeenCalledWith(expect.any(Function), {
      connectionId: "github_connection",
      plugin,
      userId: "user_owner",
    });
    expect(mocks.finishGithubGatewayMigration).toHaveBeenCalledWith(expect.any(Function), {
      connectionId: "github_connection",
      pluginInstallationId: "plugin_installation_github",
      encryptionKey: "instance-state-secret",
    });
    expect(mocks.syncGithubConnection.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.finishGithubGatewayMigration.mock.invocationCallOrder[0] ?? 0,
    );
    expect((response as Response).headers.get("location")).toBe(
      "/integrations/github-app?synced=1&hook=current&repository=braininc%2Fbraino",
    );
  });

  // Okiemute, 2026-12-25: "Add hooks when the GitHub integration is connected".
  describe("adding Braino's hook by pull request", () => {
    const connect = () =>
      action({
        request: new Request("https://meta.braino.dev/integrations/github-app", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            intent: "connect_repository",
            repository: "BrainoInc/braino",
          }),
        }),
      });
    const again = (connectionId: string) =>
      action({
        request: new Request("https://meta.braino.dev/integrations/github-app", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ intent: "hook_pull_request", connection_id: connectionId }),
        }),
      });
    const connection = {
      id: "github_connection",
      repository: "braininc/braino",
      active: true,
      gatewayConnected: true,
    };

    beforeEach(() => {
      mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(plugin);
      mocks.connectGithubRepositoryWithPlugin.mockResolvedValue(connection);
      mocks.syncGithubConnection.mockResolvedValue({ created: 0, updated: 0, unchanged: 0 });
      mocks.listGithubConnections.mockResolvedValue([connection]);
    });

    it("opens the pull request once the repository is connected and synced", async () => {
      mocks.offerHookPullRequest.mockResolvedValue({
        ok: true,
        pullRequest: { number: 12, url: "https://github.com/braininc/braino/pull/12" },
        skipped: [],
      });
      const response = (await connect()) as Response;
      expect(mocks.offerHookPullRequest).toHaveBeenCalledWith({
        provider: plugin,
        repository: "braininc/braino",
        workspaceHandle: "meta",
        host: "https://meta.braino.dev",
      });
      expect(mocks.finishGithubGatewayMigration.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.offerHookPullRequest.mock.invocationCallOrder[0] ?? 0,
      );
      expect(response.headers.get("location")).toBe(
        "/integrations/github-app?synced=1&hook=opened&repository=braininc%2Fbraino&pr=12",
      );
    });

    it("keeps the connection when GitHub refuses the pull request, and says so", async () => {
      mocks.offerHookPullRequest.mockResolvedValue({ ok: false, reason: "refused" });
      expect(((await connect()) as Response).headers.get("location")).toBe(
        "/integrations/github-app?synced=1&hook=refused&repository=braininc%2Fbraino",
      );
      mocks.offerHookPullRequest.mockRejectedValue(new Error("unexpected"));
      expect(((await connect()) as Response).headers.get("location")).toBe(
        "/integrations/github-app?synced=1&hook=unreadable&repository=braininc%2Fbraino",
      );
    });

    it("offers it again for a connected repository, without syncing", async () => {
      mocks.offerHookPullRequest.mockResolvedValue({
        ok: true,
        pullRequest: { number: 12, url: "https://github.com/braininc/braino/pull/12" },
        skipped: [],
      });
      const response = (await again("github_connection")) as Response;
      expect(mocks.syncGithubConnection).not.toHaveBeenCalled();
      expect(response.headers.get("location")).toBe(
        "/integrations/github-app?hook=opened&repository=braininc%2Fbraino&pr=12",
      );
    });

    it("refuses a repository that isn't connected through the App", async () => {
      expect(await again("someone_elses")).toEqual({
        error: "Connect the repository through the GitHub App first.",
      });
      mocks.listGithubConnections.mockResolvedValue([{ ...connection, gatewayConnected: false }]);
      expect(await again("github_connection")).toEqual({
        error: "Connect the repository through the GitHub App first.",
      });
      expect(mocks.offerHookPullRequest).not.toHaveBeenCalled();
    });
  });

  it("preserves a legacy PAT when the first gateway sync fails", async () => {
    mocks.resolveWorkspaceGithubPlugin.mockResolvedValue(plugin);
    mocks.connectGithubRepositoryWithPlugin.mockResolvedValue({ id: "github_connection" });
    mocks.syncGithubConnection.mockRejectedValue(new Error("gateway unavailable"));

    const result = await action({
      request: new Request("https://meta.braino.dev/integrations/github-app", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "connect_repository", repository: "BrainoInc/braino" }),
      }),
    });

    expect(result).toEqual({ error: "gateway unavailable" });
    expect(mocks.finishGithubGatewayMigration).not.toHaveBeenCalled();
  });
});
