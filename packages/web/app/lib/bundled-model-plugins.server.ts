import { listBundledPlugins } from "@braino/host";
import { type PluginManifest, parsePluginManifest } from "@braino/plugin-runtime";
import {
  type ModelPluginEntry,
  includedWithBraino,
  modelPluginEntry,
} from "~/lib/model-plugin-catalog";

/** Every model plugin in the bundle, the ones included with Braino first. */
export async function bundledModelPluginCatalog(): Promise<ModelPluginEntry[]> {
  const entries = (await listBundledPlugins())
    .map((bundled) => modelPluginEntry(bundled.manifest))
    .filter((entry): entry is ModelPluginEntry => entry !== null);
  return entries.sort(
    (a, b) =>
      Number(includedWithBraino(b)) - Number(includedWithBraino(a)) || a.name.localeCompare(b.name),
  );
}

/** One immutable plugin artifact shipped inside this Braino image. */
export async function bundledPlugin(
  pluginId: string,
): Promise<{ manifest: Readonly<PluginManifest>; component: Uint8Array } | null> {
  for (const bundled of await listBundledPlugins()) {
    if (
      !bundled.manifest ||
      typeof bundled.manifest !== "object" ||
      Array.isArray(bundled.manifest) ||
      (bundled.manifest as { id?: unknown }).id !== pluginId
    ) {
      continue;
    }
    return {
      manifest: parsePluginManifest(bundled.manifest),
      component: await bundled.readComponent(),
    };
  }
  return null;
}

/** One bundled model plugin, ready to install: its catalogue entry, manifest and component. */
export async function bundledModelPlugin(
  pluginId: string,
): Promise<{ entry: ModelPluginEntry; manifest: unknown; component: Uint8Array } | null> {
  const bundled = await bundledPlugin(pluginId);
  if (!bundled) return null;
  const entry = modelPluginEntry(bundled.manifest);
  return entry ? { entry, ...bundled } : null;
}
