import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PoolClient } from "@braino/db";
import type { PluginCapabilityName, PluginManifest } from "@braino/plugin-runtime";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { applyConfiguredModelsFromEnv, configuredModels } from "../configured-models.js";
import { initializeSingleWorkspace } from "../single-workspace.js";
import { getWorkspaceModelPluginReadiness } from "../workspace-model-plugins.js";

let db: PGlite;
let bundle: string;

beforeEach(async () => {
  db = await freshDb();
  bundle = await mkdtemp(join(tmpdir(), "braino-configured-models-"));
  await ship("hosted-chat", manifest("acme.hosted-chat", "chat.complete", { key: true }));
  await ship("local-chat", manifest("acme.local-chat", "chat.complete"));
  await ship("embedding", manifest("acme.embedding", "embedding.embed", { key: true }));
});

afterEach(async () => {
  await rm(bundle, { recursive: true, force: true });
});

const client = () => db as unknown as PoolClient;
const base = {
  DOCO_ENCRYPTION_KEY: "configured-models-key-with-more-than-thirty-two-characters",
  BRAINO_PLUGIN_HOST_URL: "http://plugin-host:8080",
  BRAINO_PLUGIN_HOST_API_TOKEN: "plugin-host-token-with-more-than-thirty-two-characters",
};
const both = {
  ...base,
  BRAINO_CHAT_PLUGIN: "acme.hosted-chat",
  BRAINO_CHAT_MODEL: "big-chat",
  BRAINO_CHAT_API_KEY: "chat-key",
  BRAINO_EMBEDDING_PLUGIN: "acme.embedding",
  BRAINO_EMBEDDING_API_KEY: "embedding-key",
};

function manifest(
  id: string,
  capability: PluginCapabilityName,
  options: { key?: boolean } = {},
): PluginManifest {
  return {
    protocolVersion: 2,
    id,
    name: id,
    version: "1.0.0",
    capabilities: { [capability]: 1 },
    permissions: { network: ["models.example.com"] },
    configurationSchema: {
      type: "object",
      properties: { model: { type: "string", default: `${id}-default` } },
      additionalProperties: false,
    },
    ...(options.key
      ? {
          secretSchema: {
            type: "object",
            properties: { api_key: { type: "string" } },
            required: ["api_key"],
            additionalProperties: false,
          },
        }
      : {}),
  };
}

async function ship(stem: string, shipped: PluginManifest) {
  await writeFile(join(bundle, `${stem}.manifest.json`), JSON.stringify(shipped));
  await writeFile(join(bundle, `${stem}.wasm`), new TextEncoder().encode(`component:${stem}`));
}

async function workspace() {
  return initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
}

/** A plugin service that answers both verification calls, and records what it was asked. */
function pluginService(options: { failing?: PluginCapabilityName } = {}) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const envelope = JSON.parse(String(init?.body)) as { capability: PluginCapabilityName };
    if (envelope.capability === options.failing) {
      return Response.json({ error: { code: "plugin_error" } }, { status: 422 });
    }
    return Response.json({
      outputJson: JSON.stringify(
        envelope.capability === "chat.complete"
          ? { content: "OK", model: "served-chat" }
          : { model: "served-embedding", dimensions: 3, vectors: [[0.1, 0.2, 0.3]] },
      ),
    });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("models named by the deployment's environment", () => {
  it("reads each model's plugin, model and key", async () => {
    const found = await configuredModels(both, bundle);

    expect(found.problems).toEqual([]);
    expect(found.chat).toMatchObject({
      capability: "chat.complete",
      pluginId: "acme.hosted-chat",
      model: "big-chat",
      apiKey: "chat-key",
    });
    // No model named: the plugin's own default.
    expect(found.embedding).toMatchObject({
      capability: "embedding.embed",
      pluginId: "acme.embedding",
      model: "acme.embedding-default",
      apiKey: "embedding-key",
    });
  });

  it("names nothing when the environment says nothing", async () => {
    await expect(configuredModels(base, bundle)).resolves.toEqual({
      chat: null,
      embedding: null,
      problems: [],
    });
  });

  it("leaves a model to be asked for when its settings cannot set it up", async () => {
    const missingKey = await configuredModels(
      { BRAINO_CHAT_PLUGIN: "acme.hosted-chat", BRAINO_EMBEDDING_PLUGIN: "acme.embedding" },
      bundle,
    );
    expect(missingKey.chat).toBeNull();
    expect(missingKey.embedding).toBeNull();
    expect(missingKey.problems).toEqual([
      "acme.hosted-chat needs BRAINO_CHAT_API_KEY.",
      "acme.embedding needs BRAINO_EMBEDDING_API_KEY.",
    ]);

    const wrong = await configuredModels(
      { BRAINO_CHAT_PLUGIN: "acme.absent", BRAINO_EMBEDDING_PLUGIN: "acme.local-chat" },
      bundle,
    );
    expect(wrong.chat).toBeNull();
    expect(wrong.embedding).toBeNull();
    expect(wrong.problems).toEqual([
      "BRAINO_CHAT_PLUGIN names acme.absent, which this Braino image does not include.",
      "BRAINO_EMBEDDING_PLUGIN names acme.local-chat, which does not provide an embedding model.",
    ]);
  });

  it("needs no key for a plugin that declares none", async () => {
    const found = await configuredModels(
      { BRAINO_CHAT_PLUGIN: "acme.local-chat", BRAINO_CHAT_API_KEY: "unused" },
      bundle,
    );
    expect(found.problems).toEqual([]);
    expect(found.chat).toMatchObject({ pluginId: "acme.local-chat", apiKey: null });
  });

  it("sets up both models for a workspace without asking anyone", async () => {
    const setup = await workspace();
    const service = pluginService();

    const applied = await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: service,
    });

    expect(applied.problems).toEqual([]);
    expect(applied.outcomes).toEqual([
      { capability: "chat.complete", outcome: "applied" },
      { capability: "embedding.embed", outcome: "applied" },
    ]);
    await expect(getWorkspaceModelPluginReadiness(client(), setup.workspace.id)).resolves.toEqual({
      ready: true,
      chat: "ready",
      embedding: "ready",
    });
    const stored = await db.query<{ id: string; configuration: Record<string, string> }>(
      `SELECT i.manifest->>'id' AS id, i.configuration
         FROM workspace_model_plugin_selections selected
         JOIN plugin_installations i ON i.id = selected.installation_id
        ORDER BY selected.capability`,
    );
    expect(stored.rows).toEqual([
      { id: "acme.hosted-chat", configuration: { model: "big-chat" } },
      { id: "acme.embedding", configuration: { model: "acme.embedding-default" } },
    ]);
    const secrets = await db.query<{ value_sealed: string }>(
      "SELECT value_sealed FROM plugin_installation_secrets",
    );
    expect(secrets.rows).toHaveLength(2);
    for (const row of secrets.rows) expect(row.value_sealed).not.toContain("-key");
  });

  it("leaves models that already match alone", async () => {
    await workspace();
    await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: pluginService(),
    });
    const service = pluginService();

    const again = await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: service,
    });

    expect(again.outcomes).toEqual([
      { capability: "chat.complete", outcome: "unchanged" },
      { capability: "embedding.embed", outcome: "unchanged" },
    ]);
    expect(service).not.toHaveBeenCalled();
  });

  it("applies a changed model or key, and only that one", async () => {
    const setup = await workspace();
    await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: pluginService(),
    });
    const service = pluginService();

    const changedModel = await applyConfiguredModelsFromEnv(client(), {
      env: { ...both, BRAINO_CHAT_MODEL: "bigger-chat" },
      directory: bundle,
      fetcher: service,
    });
    expect(changedModel.outcomes).toEqual([
      { capability: "chat.complete", outcome: "applied" },
      { capability: "embedding.embed", outcome: "unchanged" },
    ]);
    expect(service).toHaveBeenCalledTimes(1);

    const changedKey = await applyConfiguredModelsFromEnv(client(), {
      env: { ...both, BRAINO_CHAT_MODEL: "bigger-chat", BRAINO_EMBEDDING_API_KEY: "rotated-key" },
      directory: bundle,
      fetcher: service,
    });
    expect(changedKey.outcomes).toEqual([
      { capability: "chat.complete", outcome: "unchanged" },
      { capability: "embedding.embed", outcome: "applied" },
    ]);
    await expect(getWorkspaceModelPluginReadiness(client(), setup.workspace.id)).resolves.toEqual({
      ready: true,
      chat: "ready",
      embedding: "ready",
    });
  });

  it("reports a model the provider refuses and still sets up the other", async () => {
    const setup = await workspace();

    const applied = await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: pluginService({ failing: "chat.complete" }),
    });

    expect(applied.outcomes).toEqual([
      {
        capability: "chat.complete",
        outcome: "failed",
        reason: "Chat model verification failed.",
      },
      { capability: "embedding.embed", outcome: "applied" },
    ]);
    await expect(getWorkspaceModelPluginReadiness(client(), setup.workspace.id)).resolves.toEqual({
      ready: false,
      chat: "missing",
      embedding: "ready",
    });
  });

  it("waits for first-run setup, which creates the owner the models belong to", async () => {
    const service = pluginService();

    const applied = await applyConfiguredModelsFromEnv(client(), {
      env: both,
      directory: bundle,
      fetcher: service,
    });

    expect(applied).toEqual({ problems: [], outcomes: [] });
    expect(service).not.toHaveBeenCalled();
  });

  it("says what the deployment lacks instead of calling a provider", async () => {
    await workspace();
    const service = pluginService();

    const applied = await applyConfiguredModelsFromEnv(client(), {
      env: { ...both, DOCO_ENCRYPTION_KEY: "short" },
      directory: bundle,
      fetcher: service,
    });

    expect(applied.outcomes).toEqual([]);
    expect(applied.problems).toEqual([
      "DOCO_ENCRYPTION_KEY must contain at least 32 characters to set up the models the environment names.",
    ]);
    expect(service).not.toHaveBeenCalled();
  });
});
