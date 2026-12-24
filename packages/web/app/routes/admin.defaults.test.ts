import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelPluginEntry, ModelStep } from "~/lib/model-plugin-catalog";

const mocks = vi.hoisted(() => ({
  applyManagedModels: vi.fn(),
  operatorUrl: vi.fn((): string | null => null),
  activateWorkspaceModelPlugin: vi.fn(),
  bundledModelPlugin: vi.fn(),
  bundledPlugin: vi.fn(),
  connectWorkspaceEmailPlugin: vi.fn(),
  getCurrentUser: vi.fn(),
  installWorkspaceModelPlugin: vi.fn(),
  listPluginInstallations: vi.fn(),
  loadModelSetup: vi.fn(),
  pluginHostConnection: vi.fn(),
  pluginSecretsKey: vi.fn(),
  removePluginInstallation: vi.fn(),
  verifyWorkspaceModelPlugin: vi.fn(),
}));

vi.mock("@braino/db", () => ({
  withClient: (callback: (client: object) => unknown) => callback({}),
}));
vi.mock("@braino/host", () => ({
  PluginInstallationError: class PluginInstallationError extends Error {},
  connectWorkspaceEmailPlugin: mocks.connectWorkspaceEmailPlugin,
  listPluginInstallations: mocks.listPluginInstallations,
  removePluginInstallation: mocks.removePluginInstallation,
}));
vi.mock("@braino/host/model-plugins", () => ({
  ModelPluginVerificationError: class ModelPluginVerificationError extends Error {
    constructor(public readonly kind: "chat" | "embedding") {
      super("verification failed");
    }
  },
  activateWorkspaceModelPlugin: mocks.activateWorkspaceModelPlugin,
  installWorkspaceModelPlugin: mocks.installWorkspaceModelPlugin,
  verifyWorkspaceModelPlugin: mocks.verifyWorkspaceModelPlugin,
}));
vi.mock("~/lib/bundled-model-plugins.server", () => ({
  bundledModelPlugin: mocks.bundledModelPlugin,
  bundledPlugin: mocks.bundledPlugin,
}));
vi.mock("~/lib/configured-models.server", () => ({
  applyManagedModels: mocks.applyManagedModels,
  operatorUrl: mocks.operatorUrl,
}));
vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("~/lib/model-setup.server", () => ({
  loadModelSetup: mocks.loadModelSetup,
  pluginHostConnection: mocks.pluginHostConnection,
  pluginSecretsKey: mocks.pluginSecretsKey,
}));

import { action as indexAction, loader as indexLoader } from "./admin.defaults";
import NeedPage, { action, loader } from "./admin.defaults.$need";

const entry = (
  id: string,
  name: string,
  kind: "chat" | "embedding",
  cloud = false,
): ModelPluginEntry => ({
  id,
  name,
  kind,
  networkHosts: cloud ? ["api.openai.com"] : ["ollama:11434"],
  local: !cloud,
  requiredSecrets: cloud ? ["api_key"] : [],
  defaultModel:
    kind === "chat"
      ? cloud
        ? "gpt-4.1-mini"
        : "qwen3.5:2b"
      : cloud
        ? "text-embedding-3-small"
        : "embeddinggemma-2:270m",
  suggestedModels:
    kind === "chat"
      ? [cloud ? "gpt-4.1-mini" : "qwen3.5:2b"]
      : [cloud ? "text-embedding-3-small" : "embeddinggemma-2:270m"],
});

const catalog = [
  entry("braino.ollama-chat", "Ollama chat", "chat"),
  entry("braino.ollama-embedding", "Ollama embeddings", "embedding"),
  entry("braino.openai-chat", "OpenAI chat", "chat", true),
  entry("braino.openai-embedding", "OpenAI embeddings", "embedding", true),
];

const step = (kind: "chat" | "embedding"): ModelStep => ({
  kind,
  status: "preselected",
  pluginId: `braino.ollama-${kind}`,
  pluginName: `Ollama ${kind}`,
  model: kind === "chat" ? "qwen3.5:2b" : "embeddinggemma-2:270m",
  usesDefault: true,
  usesOwnKey: false,
});

function setup(overrides: Record<string, unknown> = {}) {
  return {
    workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    userId: "user_owner",
    isOwner: true,
    ready: false,
    managed: { chat: null, embedding: null },
    catalog,
    installed: [],
    steps: [step("chat"), step("embedding")],
    ...overrides,
  };
}

function installedModel(
  pluginId: string,
  kind: "chat" | "embedding",
  options: { active?: boolean; verified?: boolean; name?: string } = {},
) {
  return {
    installationId: `installation_${pluginId}`,
    pluginId,
    name: options.name ?? pluginId,
    kind,
    active: options.active ?? false,
    verified: options.verified ?? true,
    configuration: {
      model: kind === "chat" ? "gpt-4.1-mini" : "text-embedding-3-small",
    },
    secretNames: ["api_key"],
  };
}

function request(path: string, fields?: Record<string, string>) {
  return new Request(
    `https://meta.braino.dev${path}`,
    fields
      ? {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields),
        }
      : undefined,
  );
}

function installation(id: string, enabled = true, configuration: Record<string, string> = {}) {
  return {
    id: `installation_${id}`,
    manifest: { id, name: id, capabilities: {} },
    enabled,
    configuration,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.loadModelSetup.mockResolvedValue(setup());
  mocks.listPluginInstallations.mockResolvedValue([]);
  mocks.getCurrentUser.mockResolvedValue({ email: "owner@example.com" });
  mocks.pluginSecretsKey.mockReturnValue(
    "test-encryption-key-with-more-than-thirty-two-characters",
  );
  mocks.pluginHostConnection.mockReturnValue({
    url: "http://plugin-host:8080",
    apiToken: "host-token",
  });
  mocks.bundledModelPlugin.mockImplementation(async (id: string) => {
    const found = catalog.find((candidate) => candidate.id === id);
    return found ? { entry: found, manifest: { id }, component: new Uint8Array([1]) } : null;
  });
  mocks.bundledPlugin.mockResolvedValue({
    manifest: { id: "braino.resend" },
    component: new Uint8Array([2]),
  });
  mocks.installWorkspaceModelPlugin.mockImplementation(
    async (_client: object, input: { capability: string }) => ({
      id: `installation_${input.capability}`,
    }),
  );
});

const inUse = (kind: "chat" | "embedding", pluginId: string, model: string): ModelStep => ({
  kind,
  status: "ready",
  pluginId,
  pluginName: pluginId,
  model,
  usesDefault: false,
  usesOwnKey: true,
});

async function redirected(sent: Promise<unknown>): Promise<string | null> {
  const response = await sent.catch((thrown: unknown) => thrown);
  if (!(response instanceof Response)) throw new Error("Expected a redirect.");
  return response.headers.get("location");
}

describe("Defaults", () => {
  it("keeps chat, search and email under host management on reads and writes, preserving team chat", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    try {
      const path = "/admin/defaults";
      expect(await redirected(indexLoader({ request: request(path) }))).toBe("/admin");
      expect(await redirected(indexAction({ request: request(path, {}) }))).toBe("/admin");
      for (const need of ["chat", "embedding", "email"]) {
        const params = { need };
        expect(await redirected(loader({ request: request(`${path}/${need}`), params }))).toBe(
          "/admin",
        );
        expect(
          await redirected(
            action({ request: request(`${path}/${need}`, { intent: "remove" }), params }),
          ),
        ).toBe("/admin");
      }
      expect(mocks.applyManagedModels).not.toHaveBeenCalled();
      await expect(
        loader({ request: request("/admin/defaults/team-chat"), params: { need: "team-chat" } }),
      ).resolves.toMatchObject({ need: "team-chat", hosted: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("lists each need with the provider the workspace uses for it", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        installed: [installedModel("braino.openai-chat", "chat", { active: true })],
        steps: [inUse("chat", "braino.openai-chat", "gpt-4.1-mini"), step("embedding")],
      }),
    );
    mocks.listPluginInstallations.mockResolvedValue([
      installation("braino.slack"),
      installation("braino.resend", false),
    ]);

    const data = await indexLoader({ request: request("/admin/defaults") });

    expect(data.ready).toBe(false);
    expect(data.needs).toEqual([
      {
        need: "chat",
        provider: "braino.openai-chat",
        name: "braino.openai-chat",
        detail: "gpt-4.1-mini",
        state: "in-use",
      },
      { need: "embedding", provider: null, name: null, detail: null, state: "required" },
      { need: "email", provider: null, name: null, detail: null, state: "unset" },
      { need: "team-chat", provider: "braino.slack", name: null, detail: null, state: "in-use" },
    ]);
  });

  it("offers the providers Braino ships with, then the chat plugins the workspace added", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        ready: true,
        installed: [
          installedModel("braino.openai-chat", "chat", { active: true }),
          installedModel("braino.gemini-chat", "chat", { name: "Gemini Chat" }),
          installedModel("braino.ollama-embedding", "embedding", { active: true }),
        ],
      }),
    );

    const data = await loader({
      request: request("/admin/defaults/chat"),
      params: { need: "chat" },
    });

    expect(data.options).toEqual([
      { id: "ollama-chat", builtIn: "ollama-chat", name: null, state: "available" },
      { id: "openai-chat", builtIn: "openai-chat", name: null, state: "in-use" },
      { id: "braino.gemini-chat", builtIn: null, name: "Gemini Chat", state: "saved" },
    ]);
    // The provider in use is the one the page opens on.
    expect(data.selected).toMatchObject({ type: "model", id: "openai-chat", active: true });
  });

  it.each([
    ["chat", "openai-chat", "platform.openai.com/api-keys"],
    ["embedding", "openai-embedding", "platform.openai.com/api-keys"],
    ["email", "resend", "resend.com/api-keys"],
    ["chat", "ollama-chat", null],
    ["team-chat", "slack", null],
  ])("shows help only when %s asks for a %s API key", async (need, provider, href) => {
    const page = await loader({
      request: request(`/admin/defaults/${need}?provider=${provider}`),
      params: { need },
    });
    const router = createMemoryRouter([{ id: "page", path: "/", Component: NeedPage }], {
      hydrationData: { loaderData: { page } },
    });
    try {
      const html = renderToStaticMarkup(createElement(RouterProvider, { router }));
      expect(html.includes('name="api_key"')).toBe(!!href);
      if (href) expect(html).toContain(href);
      else expect(html).not.toContain("How to get");
    } finally {
      router.dispose();
    }
  });

  it("presents OpenAI chat as one provider with one model and one key", async () => {
    const data = await loader({
      request: request("/admin/defaults/chat?provider=openai-chat"),
      params: { need: "chat" },
    });

    expect(data.selected).toMatchObject({
      type: "model",
      id: "openai-chat",
      installed: false,
      setting: { kind: "chat", model: "gpt-4.1-mini", requiredSecrets: ["api_key"] },
    });
  });

  it("sets up chat and embeddings separately with different OpenAI keys", async () => {
    const chatResponse = await action({
      request: request("/admin/defaults/chat", {
        intent: "use",
        provider: "openai-chat",
        model: "gpt-4.1-mini",
        api_key: "sk-chat-key",
      }),
      params: { need: "chat" },
    });
    const embeddingResponse = await action({
      request: request("/admin/defaults/embedding", {
        intent: "use",
        provider: "openai-embedding",
        model: "text-embedding-3-small",
        api_key: "sk-embedding-key",
      }),
      params: { need: "embedding" },
    });

    expect(mocks.installWorkspaceModelPlugin.mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({
        capability: "chat.complete",
        plugin: expect.objectContaining({ secrets: { api_key: "sk-chat-key" } }),
      }),
      expect.objectContaining({
        capability: "embedding.embed",
        plugin: expect.objectContaining({ secrets: { api_key: "sk-embedding-key" } }),
      }),
    ]);
    expect(
      mocks.verifyWorkspaceModelPlugin.mock.calls.map(([, input]) => [
        input.capability,
        input.installationId,
      ]),
    ).toEqual([
      ["chat.complete", "installation_chat.complete"],
      ["embedding.embed", "installation_embedding.embed"],
    ]);
    expect(
      mocks.activateWorkspaceModelPlugin.mock.calls.map(([, input]) => input.capability),
    ).toEqual(["chat.complete", "embedding.embed"]);
    expect((chatResponse as Response).headers.get("location")).toBe(
      "/admin/defaults/chat?provider=openai-chat&saved=1",
    );
    expect((embeddingResponse as Response).headers.get("location")).toBe(
      "/admin/defaults/embedding?provider=openai-embedding&saved=1",
    );
  });

  it("puts the chosen provider in use in place of the one before it", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        ready: true,
        installed: [installedModel("braino.ollama-chat", "chat", { active: true })],
      }),
    );

    await action({
      request: request("/admin/defaults/chat", {
        intent: "use",
        provider: "openai-chat",
        model: "gpt-4.1-mini",
        api_key: "sk-chat-key",
      }),
      params: { need: "chat" },
    });

    expect(mocks.installWorkspaceModelPlugin).toHaveBeenCalledOnce();
    expect(mocks.verifyWorkspaceModelPlugin).toHaveBeenCalledOnce();
    expect(mocks.activateWorkspaceModelPlugin).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        capability: "chat.complete",
        installationId: "installation_chat.complete",
      }),
    );
  });

  it("puts a working chat plugin the workspace added in use without installing anything", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        ready: true,
        installed: [
          installedModel("braino.ollama-chat", "chat", { active: true }),
          installedModel("braino.gemini-chat", "chat"),
        ],
      }),
    );

    const response = await action({
      request: request("/admin/defaults/chat", { intent: "use", provider: "braino.gemini-chat" }),
      params: { need: "chat" },
    });

    expect(mocks.installWorkspaceModelPlugin).not.toHaveBeenCalled();
    expect(mocks.activateWorkspaceModelPlugin).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        capability: "chat.complete",
        installationId: "installation_braino.gemini-chat",
      }),
    );
    expect((response as Response).headers.get("location")).toBe(
      "/admin/defaults/chat?provider=braino.gemini-chat&saved=1",
    );
  });

  it("leaves an added plugin that has not passed its test out of use", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({ installed: [installedModel("braino.gemini-chat", "chat", { verified: false })] }),
    );

    const response = await action({
      request: request("/admin/defaults/chat", { intent: "use", provider: "braino.gemini-chat" }),
      params: { need: "chat" },
    });

    expect(response).toEqual({ error: expect.any(String) });
    expect(mocks.activateWorkspaceModelPlugin).not.toHaveBeenCalled();
  });

  it("changes the embedding model only once the owner accepts that search rebuilds", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        ready: true,
        installed: [installedModel("braino.ollama-embedding", "embedding", { active: true })],
      }),
    );
    const change = {
      intent: "use",
      provider: "openai-embedding",
      model: "text-embedding-3-small",
      api_key: "sk-embedding-key",
    };

    const refused = await action({
      request: request("/admin/defaults/embedding", change),
      params: { need: "embedding" },
    });

    expect(refused).toEqual({ error: expect.any(String) });
    expect(mocks.installWorkspaceModelPlugin).not.toHaveBeenCalled();

    await action({
      request: request("/admin/defaults/embedding", { ...change, rebuild: "accepted" }),
      params: { need: "embedding" },
    });

    expect(mocks.activateWorkspaceModelPlugin).toHaveBeenCalledOnce();
  });

  it("forgets only the selected provider's saved settings", async () => {
    mocks.listPluginInstallations.mockResolvedValue([
      installation("braino.ollama-chat"),
      installation("braino.ollama-embedding"),
      installation("braino.slack"),
    ]);

    await action({
      request: request("/admin/defaults/chat", { intent: "remove", provider: "ollama-chat" }),
      params: { need: "chat" },
    });

    expect(
      mocks.removePluginInstallation.mock.calls.map(([, input]) => input.installationId),
    ).toEqual(["installation_braino.ollama-chat"]);
  });

  it("refuses a provider that does not meet the need", async () => {
    const response = await action({
      request: request("/admin/defaults/chat", {
        intent: "use",
        provider: "openai-embedding",
        model: "text-embedding-3-small",
        api_key: "sk-embedding-key",
      }),
      params: { need: "chat" },
    });

    expect(response).toEqual({ error: expect.any(String) });
    expect(mocks.installWorkspaceModelPlugin).not.toHaveBeenCalled();
  });

  it("uses the Slack callback path accepted by the plugin gateway", async () => {
    const data = await loader({
      request: request("/admin/defaults/team-chat"),
      params: { need: "team-chat" },
    });

    expect(data.selected.type).toBe("slack");
    if (data.selected.type !== "slack") throw new Error("Expected Slack.");
    expect(data.selected.installUrl).toContain(
      encodeURIComponent("https://meta.braino.dev/integrations/slack-app/callback"),
    );
  });

  it("connects Resend as the workspace's email delivery", async () => {
    const response = await action({
      request: request("/admin/defaults/email", {
        intent: "connect",
        provider: "resend",
        sender: "Braino <hello@braino.dev>",
        api_key: "re_test",
        verification_recipient: "owner@example.com",
      }),
      params: { need: "email" },
    });

    expect(mocks.connectWorkspaceEmailPlugin).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        workspaceId: "workspace_meta",
        configuration: { sender: "Braino <hello@braino.dev>" },
        secrets: { api_key: "re_test" },
        verificationRecipient: "owner@example.com",
      }),
    );
    expect((response as Response).headers.get("location")).toBe(
      "/admin/defaults/email?provider=resend&saved=1",
    );
  });

  it("offers an SMTP server beside Resend for email, showing the one in use", async () => {
    mocks.listPluginInstallations.mockResolvedValue([
      installation("braino.smtp", true, {
        sender: "Braino <hello@example.com>",
        host: "smtp.example.com",
        port: "465",
        security: "tls",
        username: "hello@example.com",
      }),
    ]);

    const index = await indexLoader({ request: request("/admin/defaults") });
    const page = await loader({
      request: request("/admin/defaults/email"),
      params: { need: "email" },
    });

    expect(index.needs.find((row) => row.need === "email")).toEqual({
      need: "email",
      provider: "braino.smtp",
      name: null,
      detail: "Braino <hello@example.com>",
      state: "in-use",
    });
    expect(page.options.map((option) => [option.id, option.state])).toEqual([
      ["resend", "available"],
      ["smtp", "in-use"],
    ]);
    expect(page.selected).toMatchObject({
      type: "smtp",
      installed: true,
      sender: "Braino <hello@example.com>",
      server: "smtp.example.com:465",
    });
  });

  it("connects an SMTP server as the workspace's email delivery", async () => {
    mocks.bundledPlugin.mockResolvedValue({
      manifest: { id: "braino.smtp" },
      component: new Uint8Array([3]),
    });

    const response = await action({
      request: request("/admin/defaults/email", {
        intent: "connect",
        provider: "smtp",
        sender: "Braino <hello@example.com>",
        host: " smtp.example.com ",
        port: "587",
        security: "starttls",
        username: "hello@example.com",
        password: "app-password",
        verification_recipient: "owner@example.com",
      }),
      params: { need: "email" },
    });

    expect(mocks.bundledPlugin).toHaveBeenCalledWith("braino.smtp");
    expect(mocks.connectWorkspaceEmailPlugin).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        configuration: {
          sender: "Braino <hello@example.com>",
          host: "smtp.example.com",
          port: "587",
          security: "starttls",
          username: "hello@example.com",
        },
        secrets: { password: "app-password" },
        verificationRecipient: "owner@example.com",
      }),
    );
    expect((response as Response).headers.get("location")).toBe(
      "/admin/defaults/email?provider=smtp&saved=1",
    );
  });

  it("connects an SMTP relay that needs no login", async () => {
    await action({
      request: request("/admin/defaults/email", {
        intent: "connect",
        provider: "smtp",
        sender: "hello@example.com",
        host: "relay.example.com",
        port: "25",
        security: "starttls",
        username: "",
        password: "",
        verification_recipient: "owner@example.com",
      }),
      params: { need: "email" },
    });

    expect(mocks.connectWorkspaceEmailPlugin).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        configuration: {
          sender: "hello@example.com",
          host: "relay.example.com",
          port: "25",
          security: "starttls",
        },
        secrets: {},
      }),
    );
  });

  it.each([
    ["a port that is not a number", { port: "smtp" }],
    ["a port out of range", { port: "70000" }],
    ["an unknown security mode", { security: "ssl" }],
    ["no server", { host: "" }],
  ])("refuses SMTP settings with %s", async (_case, change) => {
    const response = await action({
      request: request("/admin/defaults/email", {
        intent: "connect",
        provider: "smtp",
        sender: "hello@example.com",
        host: "smtp.example.com",
        port: "587",
        security: "starttls",
        verification_recipient: "owner@example.com",
        ...change,
      }),
      params: { need: "email" },
    });

    expect(response).toEqual({ error: expect.any(String) });
    expect(mocks.connectWorkspaceEmailPlugin).not.toHaveBeenCalled();
  });
});

describe("a model the deployment's environment sets", () => {
  const settings = { plugin: "BRAINO_CHAT_PLUGIN", model: "BRAINO_CHAT_MODEL" };
  const managed = {
    chat: { pluginId: "braino.openai-chat", model: "gpt-4.1-mini", settings },
    embedding: null,
  };

  it("is shown as set by the deployment, beside the model the owner still chooses", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        managed,
        installed: [installedModel("braino.openai-chat", "chat", { active: true })],
        steps: [inUse("chat", "braino.openai-chat", "gpt-4.1-mini"), step("embedding")],
      }),
    );

    const data = await indexLoader({ request: request("/admin/defaults") });

    expect(data.needs.slice(0, 2)).toEqual([
      {
        need: "chat",
        provider: "braino.openai-chat",
        name: "braino.openai-chat",
        detail: "gpt-4.1-mini",
        state: "in-use",
        managed: settings,
      },
      { need: "embedding", provider: null, name: null, detail: null, state: "required" },
    ]);
    expect(data.toChoose).toBe(true);
    expect(data.managedUnused).toBe(false);
  });

  it("says so when Braino could not put it in use, and asks the owner to choose nothing", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        managed,
        installed: [installedModel("braino.ollama-embedding", "embedding", { active: true })],
        steps: [
          step("chat"),
          inUse("embedding", "braino.ollama-embedding", "embeddinggemma-2:270m"),
        ],
      }),
    );

    const data = await indexLoader({ request: request("/admin/defaults") });

    expect(data.needs[0]).toEqual({
      need: "chat",
      provider: "braino.openai-chat",
      name: "OpenAI chat",
      detail: "gpt-4.1-mini",
      state: "attention",
      managed: settings,
    });
    expect(data.toChoose).toBe(false);
    expect(data.managedUnused).toBe(true);
  });

  it("counts another model still in use as not yet the one the deployment names", async () => {
    mocks.loadModelSetup.mockResolvedValue(
      setup({
        ready: true,
        managed,
        installed: [
          installedModel("braino.ollama-chat", "chat", { active: true }),
          installedModel("braino.ollama-embedding", "embedding", { active: true }),
        ],
        steps: [
          inUse("chat", "braino.ollama-chat", "qwen3.5:2b"),
          inUse("embedding", "braino.ollama-embedding", "embeddinggemma-2:270m"),
        ],
      }),
    );

    const data = await indexLoader({ request: request("/admin/defaults") });

    expect(data.needs[0]).toMatchObject({ provider: "braino.openai-chat", state: "attention" });
    expect(data.managedUnused).toBe(true);
  });

  it("sends people to where the deployment is managed, when the deployment says where", async () => {
    mocks.loadModelSetup.mockResolvedValue(setup({ managed }));

    expect((await indexLoader({ request: request("/admin/defaults") })).operatorUrl).toBeNull();
    mocks.operatorUrl.mockReturnValue("https://console.example/instances/acme");
    expect((await indexLoader({ request: request("/admin/defaults") })).operatorUrl).toBe(
      "https://console.example/instances/acme",
    );
  });

  it("has no page where it could be changed", async () => {
    mocks.loadModelSetup.mockResolvedValue(setup({ managed }));

    expect(
      await redirected(
        loader({ request: request("/admin/defaults/chat"), params: { need: "chat" } }),
      ),
    ).toBe("/admin/defaults");
    expect(
      await redirected(
        action({
          request: request("/admin/defaults/chat", {
            intent: "use",
            provider: "ollama-chat",
            model: "qwen3.5:2b",
          }),
          params: { need: "chat" },
        }),
      ),
    ).toBe("/admin/defaults");
    expect(mocks.installWorkspaceModelPlugin).not.toHaveBeenCalled();
    // The model the deployment leaves out is still chosen here.
    const embedding = await loader({
      request: request("/admin/defaults/embedding"),
      params: { need: "embedding" },
    });
    expect(embedding.need).toBe("embedding");
  });

  it("tries again when an owner asks", async () => {
    mocks.loadModelSetup.mockResolvedValue(setup({ managed }));

    const response = await indexAction({ request: request("/admin/defaults", {}) });

    expect(mocks.applyManagedModels).toHaveBeenCalledWith({ now: true });
    expect(response.headers.get("location")).toBe("/admin/defaults");
  });

  it("leaves trying again to owners", async () => {
    mocks.loadModelSetup.mockResolvedValue(setup({ managed, isOwner: false }));

    const refused = await indexAction({ request: request("/admin/defaults", {}) }).catch(
      (thrown: unknown) => thrown,
    );

    expect((refused as Response).status).toBe(403);
    expect(mocks.applyManagedModels).not.toHaveBeenCalled();
  });
});
