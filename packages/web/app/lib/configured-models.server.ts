import { withClient } from "@braino/db";
import {
  type ConfiguredModel,
  MODEL_SETTINGS,
  applyConfiguredModelsFromEnv,
  configuredModels,
  configuredModelsLog,
} from "@braino/host";
import type { ModelKind } from "~/lib/model-plugin-catalog";

/** A model this deployment's environment sets, so nobody in the workspace is asked for it. */
export interface ManagedModel {
  pluginId: string;
  model: string;
  /** The names of the settings that choose it, to show where it is changed. */
  settings: { plugin: string; model: string };
}

export type ManagedModels = Record<ModelKind, ManagedModel | null>;

/** The models the environment sets. One it leaves out is chosen in Defaults. */
export async function managedModels(): Promise<ManagedModels> {
  const { chat, embedding } = await configuredModels();
  const managed = (configured: ConfiguredModel | null): ManagedModel | null => {
    if (!configured) return null;
    const names = MODEL_SETTINGS[configured.capability];
    return {
      pluginId: configured.pluginId,
      model: configured.model,
      settings: { plugin: names.plugin, model: names.model },
    };
  };
  return { chat: managed(chat), embedding: managed(embedding) };
}

/**
 * Where whoever runs this deployment manages it, when its environment says.
 * Braino sends people there for what it cannot change itself, such as a model
 * the deployment sets. Only a web address is taken.
 */
export function operatorUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const value = env.BRAINO_OPERATOR_URL?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** How long a failed attempt keeps the next page load from calling the provider again. */
const RETRY_AFTER_MS = 30_000;
let running: Promise<boolean> | null = null;
let lastAttempt = 0;

/**
 * Sets up the models the environment names and says whether it tried. Home
 * calls it while the models are not ready, because the app can start before
 * the plugin service and first-run setup comes after both. `now` skips the
 * wait between attempts.
 */
export async function applyManagedModels(options: { now?: boolean } = {}): Promise<boolean> {
  if (running) return running;
  if (!options.now && Date.now() - lastAttempt < RETRY_AFTER_MS) return false;
  lastAttempt = Date.now();
  running = (async () => {
    try {
      const applied = await withClient((client) => applyConfiguredModelsFromEnv(client));
      for (const line of configuredModelsLog(applied)) console.log(`[braino] ${line}`);
      return applied.outcomes.length > 0;
    } catch (error) {
      console.error("[braino] setting up the models the environment names failed", error);
      return false;
    } finally {
      running = null;
    }
  })();
  return running;
}
