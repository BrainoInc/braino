import type { PoolClient } from "@braino/db";
import {
  type PluginManifest,
  parsePluginManifest,
  pluginConfigurationChoices,
  pluginProvidesCapability,
} from "@braino/plugin-runtime";
import { openIntegrationSecret } from "@braino/shared/integration-secret";
import { bundledPluginDirectory, listBundledPlugins } from "./bundled-plugins.js";
import { type PluginHostConnection, pluginHostConnectionFromEnv } from "./plugin-invocation.js";
import { getSingleWorkspaceState } from "./single-workspace.js";
import {
  MODEL_CAPABILITIES,
  type ModelCapability,
  activateWorkspaceModelPlugin,
  getWorkspaceModelPluginReadiness,
  installWorkspaceModelPlugin,
  verifyWorkspaceModelPlugin,
} from "./workspace-model-plugins.js";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The settings that name each model. Whoever runs a deployment sets them to
 * choose its models once, so the workspace is not asked. A model they leave
 * out is asked for in Defaults, as it is without them.
 */
export const MODEL_SETTINGS = {
  "chat.complete": {
    kind: "chat",
    plugin: "BRAINO_CHAT_PLUGIN",
    model: "BRAINO_CHAT_MODEL",
    apiKey: "BRAINO_CHAT_API_KEY",
  },
  "embedding.embed": {
    kind: "embedding",
    plugin: "BRAINO_EMBEDDING_PLUGIN",
    model: "BRAINO_EMBEDDING_MODEL",
    apiKey: "BRAINO_EMBEDDING_API_KEY",
  },
} as const satisfies Record<ModelCapability, Record<string, string>>;

const API_KEY = "api_key";

/** One model the deployment's environment names, with what is needed to install it. */
export interface ConfiguredModel {
  capability: ModelCapability;
  pluginId: string;
  model: string;
  /** The provider's key, when the plugin holds one. */
  apiKey: string | null;
  manifest: Readonly<PluginManifest>;
  readComponent(): Promise<Uint8Array>;
}

export interface ConfiguredModels {
  chat: ConfiguredModel | null;
  embedding: ConfiguredModel | null;
  /** Why a model the environment names cannot be set up from it, for the deployment's log. */
  problems: string[];
}

function setting(env: Environment, name: string): string | null {
  return env[name]?.trim() || null;
}

function secretNames(schema: Readonly<Record<string, unknown>> | undefined, key: string): string[] {
  const value = schema?.[key];
  if (Array.isArray(value)) return value.filter((name): name is string => typeof name === "string");
  return value && typeof value === "object" ? Object.keys(value) : [];
}

/**
 * Reads the models the environment names and finds each one's plugin in this
 * image. A model whose settings are incomplete or name the wrong plugin is
 * left out and explained in `problems`, never half set up.
 */
export async function configuredModels(
  env: Environment = process.env,
  directory = bundledPluginDirectory(),
): Promise<ConfiguredModels> {
  const problems: string[] = [];
  const named = MODEL_CAPABILITIES.filter((capability) =>
    setting(env, MODEL_SETTINGS[capability].plugin),
  );
  const bundled = named.length > 0 ? await listBundledPlugins(directory) : [];

  const read = (capability: ModelCapability): ConfiguredModel | null => {
    const names = MODEL_SETTINGS[capability];
    const pluginId = setting(env, names.plugin);
    if (!pluginId) return null;
    const shipped = bundled.find(
      (candidate) => (candidate.manifest as { id?: unknown } | null)?.id === pluginId,
    );
    if (!shipped) {
      problems.push(`${names.plugin} names ${pluginId}, which this Braino image does not include.`);
      return null;
    }
    const manifest = parsePluginManifest(shipped.manifest);
    const provided = MODEL_CAPABILITIES.filter((candidate) =>
      pluginProvidesCapability(manifest, candidate),
    );
    if (provided.length !== 1 || provided[0] !== capability) {
      problems.push(
        `${names.plugin} names ${pluginId}, which does not provide ${
          capability === "chat.complete" ? "a chat" : "an embedding"
        } model.`,
      );
      return null;
    }
    const model =
      setting(env, names.model) ?? pluginConfigurationChoices(manifest, "model").default;
    if (!model) {
      problems.push(`${pluginId} declares no default model, so it needs ${names.model}.`);
      return null;
    }
    const required = secretNames(manifest.secretSchema, "required");
    const beyondKey = required.find((name) => name !== API_KEY);
    if (beyondKey) {
      problems.push(`${pluginId} needs a ${beyondKey} secret, which ${names.plugin} cannot give.`);
      return null;
    }
    const holdsKey = secretNames(manifest.secretSchema, "properties").includes(API_KEY);
    const apiKey = holdsKey ? setting(env, names.apiKey) : null;
    if (required.includes(API_KEY) && !apiKey) {
      problems.push(`${pluginId} needs ${names.apiKey}.`);
      return null;
    }
    return {
      capability,
      pluginId,
      model,
      apiKey,
      manifest,
      readComponent: shipped.readComponent,
    };
  };

  const chat = read("chat.complete");
  const embedding = read("embedding.embed");
  return { chat, embedding, problems };
}

export type ConfiguredModelOutcome =
  | { capability: ModelCapability; outcome: "applied" | "unchanged" }
  | { capability: ModelCapability; outcome: "failed"; reason: string };

/** Whether the workspace already runs this model exactly as the environment names it. */
async function inUseAsConfigured(
  client: PoolClient,
  workspaceId: string,
  model: ConfiguredModel,
  encryptionKey: string,
): Promise<boolean> {
  const readiness = await getWorkspaceModelPluginReadiness(client, workspaceId);
  const status = model.capability === "chat.complete" ? readiness.chat : readiness.embedding;
  if (status !== "ready") return false;
  const found = await client.query<{
    plugin_id: string;
    configuration: unknown;
    sealed_key: string | null;
  }>(
    `SELECT i.manifest->>'id' AS plugin_id, i.configuration,
            (SELECT secret.value_sealed
               FROM plugin_installation_secrets secret
              WHERE secret.installation_id = i.id AND secret.name = $3) AS sealed_key
       FROM workspace_model_plugin_selections selected
       JOIN plugin_installations i
         ON i.workspace_id = selected.workspace_id
        AND i.id = selected.installation_id
      WHERE selected.workspace_id = $1 AND selected.capability = $2 AND i.enabled`,
    [workspaceId, model.capability, API_KEY],
  );
  const row = found.rows[0];
  if (!row || row.plugin_id !== model.pluginId) return false;
  if ((row.configuration as { model?: unknown } | null)?.model !== model.model) return false;
  if (!model.apiKey) return true;
  if (!row.sealed_key) return false;
  try {
    return openIntegrationSecret(row.sealed_key, encryptionKey) === model.apiKey;
  } catch {
    // Sealed with another key: store it again with this deployment's.
    return false;
  }
}

/**
 * Installs, tests and puts in use each model the environment names, the same
 * three steps an owner takes in Defaults. A model already in use as named is
 * left alone, so a restart calls no provider. One model failing does not stop
 * the other.
 */
export async function applyConfiguredModels(
  client: PoolClient,
  input: {
    workspaceId: string;
    models: Pick<ConfiguredModels, "chat" | "embedding">;
    encryptionKey: string;
    host: PluginHostConnection;
    fetcher?: typeof fetch;
  },
): Promise<ConfiguredModelOutcome[]> {
  const outcomes: ConfiguredModelOutcome[] = [];
  for (const model of [input.models.chat, input.models.embedding]) {
    if (!model) continue;
    const { capability } = model;
    try {
      if (await inUseAsConfigured(client, input.workspaceId, model, input.encryptionKey)) {
        outcomes.push({ capability, outcome: "unchanged" });
        continue;
      }
      // Plugins belong to an owner; the first one stands in for the deployment.
      const owner = await client.query<{ user_id: string }>(
        `SELECT user_id FROM workspace_users
          WHERE workspace_id = $1 AND role = 'owner'
          ORDER BY joined_at, user_id
          LIMIT 1`,
        [input.workspaceId],
      );
      const userId = owner.rows[0]?.user_id;
      if (!userId) {
        outcomes.push({ capability, outcome: "failed", reason: "The workspace has no owner." });
        continue;
      }
      const installation = await installWorkspaceModelPlugin(client, {
        workspaceId: input.workspaceId,
        userId,
        capability,
        plugin: {
          manifest: model.manifest,
          component: await model.readComponent(),
          configuration: { model: model.model },
          ...(model.apiKey
            ? { secrets: { [API_KEY]: model.apiKey }, encryptionKey: input.encryptionKey }
            : {}),
        },
      });
      await verifyWorkspaceModelPlugin(client, {
        workspaceId: input.workspaceId,
        installationId: installation.id,
        capability,
        encryptionKey: input.encryptionKey,
        host: input.host,
        ...(input.fetcher ? { fetcher: input.fetcher } : {}),
      });
      await activateWorkspaceModelPlugin(client, {
        workspaceId: input.workspaceId,
        userId,
        capability,
        installationId: installation.id,
      });
      outcomes.push({ capability, outcome: "applied" });
    } catch (error) {
      outcomes.push({
        capability,
        outcome: "failed",
        reason: error instanceof Error ? error.message : "Setting up the model failed.",
      });
    }
  }
  return outcomes;
}

/**
 * Sets up the models this deployment's environment names, once its workspace
 * exists. Before first-run setup there is no owner for a plugin to belong to,
 * so nothing happens and the caller tries again after setup.
 */
export async function applyConfiguredModelsFromEnv(
  client: PoolClient,
  options: { env?: Environment; directory?: string; fetcher?: typeof fetch } = {},
): Promise<{ problems: string[]; outcomes: ConfiguredModelOutcome[] }> {
  const env = options.env ?? process.env;
  const models = await configuredModels(env, options.directory);
  const problems = [...models.problems];
  if (!models.chat && !models.embedding) return { problems, outcomes: [] };
  const state = await getSingleWorkspaceState(client);
  if (!state.initialized) return { problems, outcomes: [] };

  const encryptionKey = env.DOCO_ENCRYPTION_KEY?.trim();
  if (!encryptionKey || encryptionKey.length < 32) {
    problems.push(
      "DOCO_ENCRYPTION_KEY must contain at least 32 characters to set up the models the environment names.",
    );
    return { problems, outcomes: [] };
  }
  const host = pluginHostConnectionFromEnv(env);
  if (!host) {
    problems.push(
      "BRAINO_PLUGIN_HOST_URL and BRAINO_PLUGIN_HOST_API_TOKEN must be set to set up the models the environment names.",
    );
    return { problems, outcomes: [] };
  }
  const outcomes = await applyConfiguredModels(client, {
    workspaceId: state.workspace.id,
    models,
    encryptionKey,
    host,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  });
  return { problems, outcomes };
}

/** What happened to the models the environment names, in lines for the deployment's log. */
export function configuredModelsLog(applied: {
  problems: readonly string[];
  outcomes: readonly ConfiguredModelOutcome[];
}): string[] {
  return [
    ...applied.problems,
    ...applied.outcomes.flatMap((outcome) => {
      const kind = MODEL_SETTINGS[outcome.capability].kind;
      if (outcome.outcome === "failed") {
        return [`${kind} model from the environment is not in use: ${outcome.reason}`];
      }
      return outcome.outcome === "applied" ? [`${kind} model set up from the environment`] : [];
    }),
  ];
}
