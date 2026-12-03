import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { PoolClient } from "@braino/db";
import { parsePluginManifest } from "@braino/plugin-runtime";

const MANIFEST_SUFFIX = ".manifest.json";

/** One plugin shipped inside this Braino image: `<stem>.manifest.json` beside `<stem>.wasm`. */
export interface BundledPlugin {
  manifest: unknown;
  readComponent(): Promise<Uint8Array>;
}

/** Where this image keeps its bundled plugins. */
export function bundledPluginDirectory(): string {
  return process.env.BRAINO_PLUGIN_BUNDLE_DIR?.trim() || "/app/plugins";
}

/** A deployment without a plugin bundle has no bundled plugins; it is not an error. */
export async function listBundledPlugins(
  directory = bundledPluginDirectory(),
): Promise<BundledPlugin[]> {
  const found = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const files = found.filter((file) => file.endsWith(MANIFEST_SUFFIX)).sort();
  return Promise.all(
    files.map(async (file) => {
      const stem = file.slice(0, -MANIFEST_SUFFIX.length);
      return {
        manifest: JSON.parse(await readFile(resolve(directory, file), "utf8")) as unknown,
        readComponent: () => readFile(resolve(directory, `${stem}.wasm`)),
      };
    }),
  );
}

/**
 * An installation of a bundled plugin runs the build this image ships, so
 * upgrading Braino upgrades it. Installing stored the component the image had
 * then; this moves every installation whose manifest or component differs to
 * the bundled ones, keeping its configuration, secrets, enabled state and
 * verification. A manifest asking for more access still revokes the grants it
 * widens. Returns how many installations moved.
 */
export async function refreshBundledPluginInstallations(
  client: PoolClient,
  directory = bundledPluginDirectory(),
): Promise<number> {
  let moved = 0;
  for (const bundled of await listBundledPlugins(directory)) {
    const manifest = JSON.stringify(parsePluginManifest(bundled.manifest));
    const pluginId = (JSON.parse(manifest) as { id: string }).id;
    const installed = await client.query(
      "SELECT 1 FROM plugin_installations WHERE manifest->>'id' = $1 LIMIT 1",
      [pluginId],
    );
    if (!installed.rows[0]) continue;
    const component = await bundled.readComponent();
    const digest = `sha256:${createHash("sha256").update(component).digest("hex")}`;
    const stale = await client.query(
      `SELECT 1 FROM plugin_installations
        WHERE manifest->>'id' = $1 AND (artifact_digest <> $2 OR manifest <> $3::jsonb)
        LIMIT 1`,
      [pluginId, digest, manifest],
    );
    if (!stale.rows[0]) continue;
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO plugin_artifacts (digest, component) VALUES ($1, $2)
         ON CONFLICT (digest) DO NOTHING`,
        [digest, Buffer.from(component)],
      );
      const updated = await client.query(
        `UPDATE plugin_installations
            SET manifest = $3::jsonb, artifact_digest = $2, updated_at = now()
          WHERE manifest->>'id' = $1 AND (artifact_digest <> $2 OR manifest <> $3::jsonb)
          RETURNING id`,
        [pluginId, digest, manifest],
      );
      await client.query("COMMIT");
      moved += updated.rows.length;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  return moved;
}
