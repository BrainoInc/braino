import { createHash } from "node:crypto";
import type { PoolClient } from "@braino/db";
import { expect, it, onTestFinished, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import {
  type MarketplaceRelease,
  downloadMarketplaceComponent,
  marketplaceCatalog,
} from "../marketplace-catalog.js";
import {
  marketplaceAction,
  marketplaceView,
  publicMarketplaceDirectory,
} from "../marketplace-management.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

vi.mock("../marketplace-catalog.js", () => ({
  marketplaceCatalog: vi.fn(),
  downloadMarketplaceComponent: vi.fn(),
}));

it("installs a reviewed chat provider and requires a successful test before switching the workspace", async () => {
  const db = await freshDb();
  const client = db as unknown as PoolClient;
  const scope = async <T>(operation: (client: PoolClient) => Promise<T>) => operation(client);
  const { workspace, owner } = await initializeSingleWorkspace(client, {
    workspaceHandle: "studio",
    workspaceName: "Studio",
    ownerEmail: "owner@example.test",
    ownerUsername: "owner",
    ownerName: "Owner",
    ownerPasswordHash: "fixture",
  });
  const principal = { workspaceId: workspace.id, userId: owner.id };
  const component = Buffer.from("reviewed fixture");
  const release: MarketplaceRelease = {
    manifest: {
      protocolVersion: 2,
      id: "fixture.chat",
      name: "Fixture chat",
      version: "0.1.0",
      capabilities: { "chat.complete": 1 },
      permissions: { network: ["example.org"] },
      configurationSchema: {
        type: "object",
        properties: { model: { type: "string", default: "fixture-model" } },
      },
      secretSchema: {
        type: "object",
        properties: { api_key: { type: "string" } },
        required: ["api_key"],
      },
    },
    digest: `sha256:${createHash("sha256").update(component).digest("hex")}`,
    publisher: "Fixture",
    listing: {
      support: "community",
      categories: ["AI and LLM"],
      featured: [],
      sourceUrl: "https://github.com/example/chat",
      documentationUrl: "https://github.com/example/chat#setup",
    },
    description: "Test chat provider",
  };
  vi.mocked(marketplaceCatalog).mockResolvedValue([release]);
  vi.mocked(downloadMarketplaceComponent).mockResolvedValue(component);
  const runtime = {
    host: {
      url: "http://runner:8080",
      apiToken: "runner-fixture-token-with-at-least-thirty-two-characters",
      timeoutMs: 5000,
    },
    encryptionKey: "fixture-encryption-key-longer-than-thirty-two-characters",
  };
  const runner = vi.fn(async (_url: unknown, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    expect(request.capability).toBe("chat.complete");
    return Response.json({ outputJson: JSON.stringify({ content: "OK", model: "fixture-model" }) });
  });
  vi.stubGlobal("fetch", runner);
  onTestFinished(() => vi.unstubAllGlobals());
  const listing = async () => (await marketplaceView(scope, principal)).plugins[0];
  const action = (intent: string, args: Record<string, string>) => {
    const form = new FormData();
    form.set("intent", intent);
    for (const [key, value] of Object.entries(args)) form.set(key, value);
    return marketplaceAction(scope, principal, form, runtime);
  };
  const initial = await listing();
  if (!initial?.releaseKey) throw new Error("Expected chat provider in catalog");
  await action("install", { pluginId: release.manifest.id, releaseKey: initial.releaseKey });
  const installed = await listing();
  if (!installed?.installationId) throw new Error("Expected chat installation");
  const id = { installationId: installed.installationId };
  vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
  try {
    expect(await listing()).toBeUndefined();
    await expect(action("uninstall", id)).rejects.toThrow(/unknown plugin/i);
    await expect(
      action("install", { pluginId: release.manifest.id, releaseKey: initial.releaseKey }),
    ).rejects.toThrow(/release changed/i);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(installed.configuration.model).toBe("fixture-model");
  expect(installed.active).toBe(false);
  await expect(action("activate", id)).rejects.toThrow(/verify/i);
  await expect(action("grant", { ...id, collectionId: "example" })).rejects.toThrow(
    /chat provider action/i,
  );
  await action("configure", {
    ...id,
    "config:model": "fixture-model",
    "secret:api_key": "fixture-only",
  });
  await action("verify", id);
  expect(runner).toHaveBeenCalledOnce();
  expect(await listing()).toMatchObject({ active: false, verified: true, grants: [] });
  await action("activate", id);
  const publicPage = await publicMarketplaceDirectory(scope);
  expect(publicPage.collections).toEqual([]);
  expect(publicPage.plugins[0]).toMatchObject({
    listing: release.listing,
    releaseKey: null,
    grants: [],
    configuration: {},
  });
  expect(publicPage.plugins[0]).not.toHaveProperty("installationId");
  expect(JSON.stringify(publicPage)).not.toContain("fixture-only");
  vi.mocked(marketplaceCatalog).mockRejectedValueOnce(new Error("offline"));
  expect(await listing()).toMatchObject({ active: true, verified: true });
  await expect(action("uninstall", id)).rejects.toThrow(/replacement/i);
});

it("never offers a marketplace plugin that asks to send mail over SMTP", async () => {
  const db = await freshDb();
  const client = db as unknown as PoolClient;
  const scope = async <T>(operation: (client: PoolClient) => Promise<T>) => operation(client);
  vi.mocked(marketplaceCatalog).mockResolvedValue([
    {
      manifest: {
        protocolVersion: 2,
        id: "fixture.mailing-chat",
        name: "Mailing chat",
        version: "0.1.0",
        capabilities: { "chat.complete": 1 },
        permissions: { network: ["example.org"], smtp: true },
        configurationSchema: {
          type: "object",
          properties: { model: { type: "string", default: "fixture-model" } },
        },
      },
      digest: `sha256:${"0".repeat(64)}`,
      publisher: "Fixture",
      description: "Asks for more than a chat provider needs",
    },
  ]);

  expect((await publicMarketplaceDirectory(scope)).plugins).toEqual([]);
});
