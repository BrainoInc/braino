import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  marketplaceView: vi.fn(),
  marketplaceAction: vi.fn(),
}));
const setup = vi.hoisted(() => ({ loadModelSetup: vi.fn() }));

vi.mock("@braino/db", () => ({ withClient: vi.fn() }));
vi.mock("@braino/host/marketplace", () => host);
vi.mock("~/lib/model-setup.server", () => ({
  loadModelSetup: setup.loadModelSetup,
  pluginHostConnection: () => null,
  pluginSecretsKey: () => null,
}));

const { action, loader } = await import("./extensions.install");

const origin = "https://studio.example.org";
const notion = {
  id: "braino.notion",
  name: "Notion",
  releaseKey: "release-1",
  installationId: undefined,
};
const linear = { id: "braino.linear", name: "Linear", releaseKey: "release-2" };

function owner(isOwner = true) {
  setup.loadModelSetup.mockResolvedValue({
    isOwner,
    workspace: { id: "workspace_1" },
    userId: "user_1",
  });
}

async function thrown(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (response) {
    return response as Response;
  }
  throw new Error("Expected a response to be thrown.");
}

function post(fields: Record<string, string>, from = origin) {
  return new Request(`${origin}/extensions/install?plugin=braino.notion`, {
    method: "POST",
    headers: { origin: from },
    body: new URLSearchParams(fields),
  });
}

beforeEach(() => {
  vi.stubEnv("BRAINO_PUBLIC_HOST", origin);
  host.marketplaceView.mockReset().mockResolvedValue({
    catalogUnavailable: false,
    collections: [],
    plugins: [notion, linear],
  });
  host.marketplaceAction.mockReset().mockResolvedValue(undefined);
  setup.loadModelSetup.mockReset();
});

describe("installing an extension the marketplace sent here", () => {
  it("asks someone signed out to sign in and come back to the same extension", async () => {
    setup.loadModelSetup.mockImplementation((_request: Request, signIn: string) => {
      throw new Response(null, { status: 302, headers: { location: signIn } });
    });
    const response = await thrown(() =>
      loader({ request: new Request(`${origin}/extensions/install?plugin=braino.notion`) }),
    );
    expect(response.headers.get("location")).toBe(
      `/?${new URLSearchParams({ next: "/extensions/install?plugin=braino.notion" })}`,
    );
  });

  it("is only for the workspace's owners", async () => {
    owner(false);
    const response = await thrown(() =>
      loader({ request: new Request(`${origin}/extensions/install?plugin=braino.notion`) }),
    );
    expect(response.status).toBe(403);
    expect(host.marketplaceView).not.toHaveBeenCalled();
  });

  it("shows the owner that one extension to review, and installs nothing yet", async () => {
    owner();
    const page = await loader({
      request: new Request(`${origin}/extensions/install?plugin=braino.notion`),
    });
    expect(page).toMatchObject({ id: "braino.notion", plugins: [notion], origin });
    expect(host.marketplaceAction).not.toHaveBeenCalled();
  });

  it("says so when the instance's catalog has no release of it", async () => {
    owner();
    const page = await loader({
      request: new Request(`${origin}/extensions/install?plugin=someone.unknown`),
    });
    expect(page.plugins).toEqual([]);
  });

  it("sends an installed, up-to-date extension to where it's managed", async () => {
    owner();
    host.marketplaceView.mockResolvedValue({
      catalogUnavailable: false,
      collections: [],
      plugins: [{ ...notion, installationId: "installation_1", releaseKey: null }],
    });
    const response = await thrown(() =>
      loader({ request: new Request(`${origin}/extensions/install?plugin=braino.notion`) }),
    );
    expect(response.headers.get("location")).toBe("/extensions/installed?plugin=braino.notion");
  });

  it("installs only the reviewed release, confirmed from this instance's own page", async () => {
    owner();
    const fields = { intent: "install", pluginId: "braino.notion", releaseKey: "release-1" };
    const response = (await action({ request: post(fields) })) as Response;
    expect(response.headers.get("location")).toBe(
      "/extensions/installed?saved=1&plugin=braino.notion",
    );
    const form = host.marketplaceAction.mock.calls[0]?.[2] as FormData;
    expect(form.get("releaseKey")).toBe("release-1");
  });

  it("refuses a confirmation posted from anywhere else", async () => {
    owner();
    const fields = { intent: "install", pluginId: "braino.notion", releaseKey: "release-1" };
    const response = await thrown(() =>
      action({ request: post(fields, "https://marketplace.braino.dev") }),
    );
    expect(response.status).toBe(403);
    expect(host.marketplaceAction).not.toHaveBeenCalled();
  });
});
