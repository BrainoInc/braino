import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyManagedModels: vi.fn(async () => false),
  managedModels: vi.fn(
    async (): Promise<Record<string, object | null>> => ({
      chat: null,
      embedding: null,
    }),
  ),
  clearSessionCookie: vi.fn(),
  setupTokenError: vi.fn((): string | null => null),
  getCurrentUser: vi.fn(),
  getSingleWorkspaceState: vi.fn(),
  getWorkspaceModelPluginReadiness: vi.fn(),
  initializeSingleWorkspace: vi.fn(),
  hashPassword: vi.fn(),
  passwordError: vi.fn(),
}));

vi.mock("@braino/db", () => ({
  withClient: (callback: (client: object) => unknown) => callback({}),
}));
vi.mock("@braino/host", () => ({
  clearPasswordSignInAttempts: vi.fn(),
  getSingleWorkspaceState: mocks.getSingleWorkspaceState,
  initializeSingleWorkspace: mocks.initializeSingleWorkspace,
  reservePasswordSignInAttempt: vi.fn(),
}));
vi.mock("@braino/host/model-plugins", () => ({
  getWorkspaceModelPluginReadiness: mocks.getWorkspaceModelPluginReadiness,
}));
vi.mock("~/lib/configured-models.server", () => ({
  applyManagedModels: mocks.applyManagedModels,
  managedModels: mocks.managedModels,
}));
vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("~/lib/password.server", () => ({
  hashPassword: mocks.hashPassword,
  passwordError: mocks.passwordError,
  verifyPassword: vi.fn(),
}));
vi.mock("~/lib/session.server", () => ({
  clearSessionCookie: mocks.clearSessionCookie,
  createSessionCookie: () => "braino_session=test; Path=/",
}));
vi.mock("~/lib/second-factor.server", () => ({
  accountById: vi.fn(),
  afterPassword: vi.fn(),
  signedIn: async (_userId: string, next: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: next, "Set-Cookie": "braino_session=test; Path=/" },
    }),
}));
vi.mock("~/lib/setup-token.server", () => ({ setupTokenError: mocks.setupTokenError }));
vi.mock("~/lib/sign-in.server", () => ({ passwordAttemptBuckets: vi.fn() }));

import Home, { action, loader } from "./_index";

describe("sign out", () => {
  it("ends only the current browser session", async () => {
    mocks.clearSessionCookie.mockReturnValue("braino_session=; Max-Age=0; Path=/");
    const response = await action({
      request: new Request("https://meta.braino.dev/", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "signout" }),
      }),
    });

    expect(response).toBeInstanceOf(Response);
    if (!(response instanceof Response)) throw new Error("Expected sign out to redirect.");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.getSingleWorkspaceState).not.toHaveBeenCalled();
  });
});

function renderHome(home: object) {
  const router = createMemoryRouter([{ id: "home", path: "/", Component: Home }], {
    hydrationData: { loaderData: { home } },
  });
  try {
    return renderToStaticMarkup(createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
}

describe("first-run workspace setup", () => {
  it("never serves a manual token field or an unready form on a managed Braino", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    try {
      mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
      const data = await loader({ request: new Request("https://acme.braino.space/") });
      const html = renderHome(data);
      expect(html).toContain("Connecting…");
      expect(html).not.toContain("Create your Braino");
      expect(html).not.toContain("Setup token");
      expect(html).not.toContain('name="setup_token"');
      expect(html).not.toContain("<form");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps manual setup on self-hosted Brainos even with both models configured", () => {
    const render = (central: boolean) =>
      renderHome({ screen: "setup", modelsToChoose: 0, managed: false, central });
    const account = render(true);
    expect(account).toMatch(/<main class="[^"]*max-w-md/);
    expect(account).not.toContain("sm:grid-cols-2");
    expect(account).toContain('action="/sign-in/braino"');
    expect(account).toContain('name="workspace_name"');
    expect(account).toContain('name="workspace_handle"');
    expect(account).toContain('name="setup_token"');
    expect(account).not.toContain('name="owner_username"');
    expect(account).not.toContain('name="owner_email"');
    expect(account).not.toContain('name="password"');
    expect(account).toContain("Create with a password instead");
    const local = render(false);
    expect(local).not.toContain("/sign-in/braino");
    expect(local).toContain('name="owner_username"');
    expect(local).toContain('name="password"');
  });

  it("creates the workspace before asking the owner to install an AI app", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    mocks.hashPassword.mockResolvedValue("scrypt$test");
    mocks.passwordError.mockReturnValue(null);
    mocks.initializeSingleWorkspace.mockResolvedValue({
      owner: { id: "user_owner", stamp: "stamp_owner" },
      workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    });
    const body = new URLSearchParams({
      intent: "setup",
      workspace_name: "Meta Braino",
      workspace_handle: "meta-braino",
      owner_name: "Owner",
      owner_username: "owner",
      owner_email: "owner@example.com",
      setup_token: "valid-setup-token",
      password: "generated-password-123",
    });

    const response = await action({
      request: new Request("https://meta.braino.dev/?index", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
    });

    expect(mocks.hashPassword).toHaveBeenCalledWith("generated-password-123");
    expect(mocks.initializeSingleWorkspace).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ ownerPasswordHash: "scrypt$test" }),
    );
    expect(response).toBeInstanceOf(Response);
    if (!(response instanceof Response)) throw new Error("Expected setup to redirect.");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
  });

  it("returns validation failures as inline action data", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    mocks.passwordError.mockReturnValue("Use at least 12 characters.");
    const body = new URLSearchParams({
      intent: "setup",
      setup_token: "valid-setup-token",
      password: "short",
    });

    const result = await action({
      request: new Request("https://meta.braino.dev/?index", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
    });

    expect(result).toEqual({ error: "Use at least 12 characters." });
    expect(mocks.hashPassword).not.toHaveBeenCalled();
  });

  it("says when it was the setup token that was refused, so the form can ask for it", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    mocks.setupTokenError.mockReturnValueOnce("Setup token is incorrect.");

    const result = await action({
      request: new Request("https://meta.braino.dev/?index", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "setup", setup_token: "from-an-old-link" }),
      }),
    });

    expect(result).toEqual({ error: "Setup token is incorrect.", tokenRefused: true });
  });

  it("preserves password characters exactly", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    mocks.hashPassword.mockResolvedValue("scrypt$test");
    mocks.passwordError.mockReturnValue(null);
    mocks.initializeSingleWorkspace.mockResolvedValue({
      owner: { id: "user_owner", stamp: "stamp_owner" },
      workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    });
    const password = "  generated password 123  ";
    const body = new URLSearchParams({
      intent: "setup",
      workspace_name: "Meta Braino",
      workspace_handle: "meta-braino",
      owner_name: "Owner",
      owner_username: "owner",
      owner_email: "owner@example.com",
      setup_token: "valid-setup-token",
      password,
    });

    await action({
      request: new Request("https://meta.braino.dev/?index", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
    });

    expect(mocks.passwordError).toHaveBeenCalledWith(password, expect.any(Function));
    expect(mocks.hashPassword).toHaveBeenCalledWith(password);
  });

  it("renders one password-manager-friendly setup field", () => {
    const source = readFileSync(new URL("./_index.tsx", import.meta.url), "utf8");

    expect(source).toContain('name="password"');
    expect(source).toContain('autoComplete="new-password"');
    expect(source).toContain("maxLength={200}");
    expect(source).not.toContain("password_confirmation");
    expect(source).not.toContain("Confirm password");
  });

  it("keeps provider internals out of workspace creation", () => {
    const source = readFileSync(new URL("./_index.tsx", import.meta.url), "utf8");
    const setup = source.slice(source.indexOf("function Setup"), source.indexOf("function SignIn"));

    expect(setup).not.toContain('name="chat_model"');
    expect(setup).not.toContain('name="embedding_model"');
    expect(setup).not.toContain('name="embedding_dimensions"');
    expect(setup).toContain("Step 1 of 2");
  });
});

describe("models the deployment's environment sets", () => {
  const managed = { pluginId: "braino.anthropic-chat", model: "claude-sonnet-5-5" };
  const signedIn = () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({
      initialized: true,
      workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    });
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_owner",
      email: "owner@example.com",
      username: "owner",
      name: "Owner",
    });
  };

  it("leaves managed model setup to the host", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    try {
      mocks.managedModels.mockClear();
      const home = () => loader({ request: new Request("https://workspace.example/") });
      mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
      await expect(home()).resolves.toEqual({
        screen: "setup",
        modelsToChoose: 0,
        managed: true,
        central: false,
      });
      expect(mocks.managedModels).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("tells first-run setup how many models are left for the owner to choose", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    const request = () => new Request("https://meta.braino.dev/");

    await expect(loader({ request: request() })).resolves.toEqual({
      screen: "setup",
      managed: false,
      modelsToChoose: 2,
      central: false,
    });
    mocks.managedModels.mockResolvedValueOnce({ chat: managed, embedding: null });
    await expect(loader({ request: request() })).resolves.toEqual({
      screen: "setup",
      managed: false,
      modelsToChoose: 1,
      central: false,
    });
    mocks.managedModels.mockResolvedValueOnce({ chat: managed, embedding: managed });
    await expect(loader({ request: request() })).resolves.toEqual({
      screen: "setup",
      managed: false,
      modelsToChoose: 0,
      central: false,
    });
  });

  it("puts them in use as soon as the workspace exists", async () => {
    mocks.applyManagedModels.mockClear();
    mocks.getSingleWorkspaceState.mockResolvedValue({ initialized: false });
    mocks.hashPassword.mockResolvedValue("scrypt$test");
    mocks.passwordError.mockReturnValue(null);
    mocks.initializeSingleWorkspace.mockResolvedValue({
      owner: { id: "user_owner", stamp: "stamp_owner" },
      workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    });

    await action({
      request: new Request("https://meta.braino.dev/?index", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          intent: "setup",
          workspace_name: "Meta Braino",
          workspace_handle: "meta-braino",
          owner_name: "Owner",
          owner_username: "owner",
          owner_email: "owner@example.com",
          setup_token: "valid-setup-token",
          password: "generated-password-123",
        }),
      }),
    });

    expect(mocks.applyManagedModels).toHaveBeenCalledWith({ now: true });
  });

  it("tries them again from home instead of sending the owner to choose", async () => {
    signedIn();
    mocks.applyManagedModels.mockClear();
    mocks.applyManagedModels.mockResolvedValueOnce(true);
    mocks.getWorkspaceModelPluginReadiness
      .mockReset()
      .mockResolvedValueOnce({ ready: false, chat: "missing", embedding: "missing" })
      .mockResolvedValueOnce({ ready: false, chat: "ready", embedding: "missing" });

    const sent = await loader({ request: new Request("https://meta.braino.dev/") }).catch(
      (thrown: unknown) => thrown,
    );

    expect(mocks.applyManagedModels).toHaveBeenCalledTimes(1);
    // Read again after the attempt, and still short of one model: Defaults explains.
    expect(mocks.getWorkspaceModelPluginReadiness).toHaveBeenCalledTimes(2);
    expect(sent).toBeInstanceOf(Response);
    if (!(sent instanceof Response)) throw new Error("Expected a redirect to Defaults.");
    expect(sent.headers.get("location")).toBe("/admin/defaults");
  });
});

describe("AI app readiness gate", () => {
  it("sends an initialized workspace to apps until one AI app is ready", async () => {
    mocks.getSingleWorkspaceState.mockResolvedValue({
      initialized: true,
      workspace: { id: "workspace_meta", handle: "meta-braino", name: "Meta Braino" },
    });
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_owner",
      email: "owner@example.com",
      username: "owner",
      name: "Owner",
    });
    mocks.getWorkspaceModelPluginReadiness.mockResolvedValue({
      ready: false,
      chat: "missing",
      embedding: "ready",
    });

    const sent = await loader({ request: new Request("https://meta.braino.dev/") }).catch(
      (thrown: unknown) => thrown,
    );

    expect(sent).toBeInstanceOf(Response);
    if (!(sent instanceof Response)) throw new Error("Expected a redirect to model setup.");
    expect(sent.status).toBe(302);
    expect(sent.headers.get("location")).toBe("/admin/defaults");
  });

  it("has no model form or install action of its own", () => {
    const source = readFileSync(new URL("./_index.tsx", import.meta.url), "utf8");

    expect(source).not.toContain("install_model_provider");
    expect(source).not.toContain("ModelsRequired");
    expect(source).not.toContain("api_key");
    expect(source).not.toContain("assignWorkspaceModelPlugin");
  });
});

describe("workspace homepage", () => {
  it("shows the workspace directly without a directory breadcrumb", () => {
    const html = renderHome({
      screen: "dashboard",
      workspace: { id: "ws", handle: "acme", name: "Acme", constitution: "" },
      user: { name: "Owner" },
      collections: [],
      range: "live",
    });
    expect(html).toMatch(/<h1[^>]*>acme<\/h1>/);
    expect(html).not.toContain("Workspaces");
    expect(html.slice(0, html.indexOf("<h1"))).not.toContain("<nav");
  });

  it("uses the hosted Braino Orbit experience instead of the legacy collection directory", () => {
    const source = readFileSync(new URL("./_index.tsx", import.meta.url), "utf8");
    const home = source.slice(source.indexOf("function WorkspaceHome"));

    expect(home).toContain("<Orbit");
    expect(home).toContain("range={data.range}");
    expect(home).not.toContain("Collections in this workspace");
  });
});
