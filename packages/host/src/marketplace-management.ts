import { createHash } from "node:crypto";
import type { PoolClient } from "@braino/db";
import type { PluginManifest } from "@braino/plugin-runtime";
import type { ClientScope } from "./client-scope.js";
import {
  type MarketplaceRelease,
  downloadMarketplaceComponent,
  marketplaceCatalog,
} from "./marketplace-catalog.js";
import {
  grantPluginCollection,
  listPluginCollectionGrants,
  revokePluginCollection,
  syncPluginCollection,
} from "./marketplace.js";
import {
  PluginInstallationError,
  configurePluginInstallation,
  installPluginInTransaction,
  listPluginInstallations,
  removePluginInstallation,
  requireWorkspacePluginOwner,
} from "./plugin-installations.js";
import type { PluginHostConnection } from "./plugin-invocation.js";

type Owner = { workspaceId: string; userId: string };
function sourcePlugin(manifest: Readonly<PluginManifest>) {
  return (
    Object.keys(manifest.capabilities).length === 1 && manifest.capabilities["source.pull"] === 1
  );
}

export function marketplaceReleaseKey(release: MarketplaceRelease) {
  return createHash("sha256").update(JSON.stringify(release)).digest("hex");
}

function consentKey(installation: { artifactDigest: string; manifest: Readonly<PluginManifest> }) {
  return createHash("sha256")
    .update(installation.artifactDigest)
    .update(JSON.stringify(installation.manifest))
    .digest("hex");
}

export function expandsPluginAccess(old: Readonly<PluginManifest>, next: Readonly<PluginManifest>) {
  return (
    next.permissions.network.some((host) => !old.permissions.network.includes(host)) ||
    Object.keys(next.capabilities).some((key) => !Object.hasOwn(old.capabilities, key)) ||
    fields(next.secretSchema).some(
      (field) => !fields(old.secretSchema).some((before) => before.name === field.name),
    )
  );
}

function fields(schema?: Readonly<Record<string, unknown>>) {
  return Object.entries(schema?.properties ?? {}).map(([name, value]) => ({
    name,
    label: typeof value?.title === "string" ? value.title : name,
    required: Array.isArray(schema?.required) && schema.required.includes(name),
  }));
}

export async function marketplaceView(withClient: ClientScope, owner: Owner) {
  const local = await withClient(async (client) => {
    const installed = (await listPluginInstallations(client, owner)).filter((i) =>
      sourcePlugin(i.manifest),
    );
    const grants = await listPluginCollectionGrants(client, owner.workspaceId);
    const collections = await client.query<{ id: string; handle: string }>(
      "SELECT id, handle FROM collections WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY handle",
      [owner.workspaceId],
    );
    return { installed, grants, collections: collections.rows };
  });
  let releases: MarketplaceRelease[] = [];
  let catalogUnavailable = false;
  try {
    releases = (await marketplaceCatalog()).filter((r) => sourcePlugin(r.manifest));
  } catch {
    catalogUnavailable = true;
  }
  return {
    collections: local.collections,
    catalogUnavailable,
    plugins: [
      ...new Set([
        ...releases.map((r) => r.manifest.id),
        ...local.installed.map((i) => i.manifest.id),
      ]),
    ].map((id) => {
      const release = releases.find((r) => r.manifest.id === id);
      const installation = local.installed.find((i) => i.manifest.id === id);
      const manifest = installation?.manifest ?? release?.manifest;
      if (!manifest) throw new Error("Plugin listing unavailable.");
      return {
        id,
        name: manifest.name,
        description: release?.description,
        publisher: release?.publisher,
        version: installation?.manifest.version,
        availableVersion: release?.manifest.version,
        releaseKey:
          release &&
          (!installation ||
            installation.artifactDigest !== release.digest ||
            installation.manifest.version !== release.manifest.version)
            ? marketplaceReleaseKey(release)
            : null,
        network: release?.manifest.permissions.network ?? manifest.permissions.network,
        capabilities: Object.keys(release?.manifest.capabilities ?? manifest.capabilities),
        expandedAccess: Boolean(
          installation && release && expandsPluginAccess(installation.manifest, release.manifest),
        ),
        grantKey: installation && consentKey(installation),
        installedNetwork: installation?.manifest.permissions.network,
        installationId: installation?.id,
        configuration: installation?.configuration ?? {},
        settings: fields(manifest.configurationSchema),
        secrets: fields(manifest.secretSchema),
        grants: local.grants
          .filter((g) => g.installationId === installation?.id)
          .map((g) => g.collectionId),
      };
    }),
  };
}

function invalid(message: string, status = 400): never {
  throw new PluginInstallationError(message, "marketplace_request_invalid", status);
}

function formValues(names: ReturnType<typeof fields>, form: FormData, prefix: string) {
  return Object.fromEntries(
    names.flatMap(({ name }) => {
      const value = form.get(prefix + name);
      return typeof value === "string" && value.trim() ? [[name, value.trim()]] : [];
    }),
  );
}

async function installReviewed(
  client: PoolClient,
  owner: Owner,
  release: MarketplaceRelease,
  component: Uint8Array,
) {
  await client.query("BEGIN");
  try {
    await requireWorkspacePluginOwner(client, owner.workspaceId, owner.userId);
    const current = await client.query<{
      id: string;
      configuration: Record<string, string>;
      manifest: PluginManifest;
    }>(
      "SELECT id,configuration,manifest FROM plugin_installations WHERE workspace_id=$1 AND manifest->>'id'=$2 FOR UPDATE",
      [owner.workspaceId, release.manifest.id],
    );
    const previous = current.rows[0];
    if (previous && !sourcePlugin(previous.manifest))
      invalid("That identifier belongs to another installed plugin.", 409);
    const allowedSettings = new Set(
      fields(release.manifest.configurationSchema).map((s) => s.name),
    );
    const configuration = Object.fromEntries(
      Object.entries(previous?.configuration ?? {}).filter(([key]) => allowedSettings.has(key)),
    );
    if (previous && expandsPluginAccess(previous.manifest, release.manifest)) {
      await client.query(
        "UPDATE connector_connections SET active=false,sync_token=NULL,sync_started_at=NULL WHERE plugin_installation_id=$1",
        [previous.id],
      );
    }
    if (previous) {
      await client.query(
        "DELETE FROM plugin_installation_secrets WHERE installation_id=$1 AND NOT(name=ANY($2::text[]))",
        [previous.id, fields(release.manifest.secretSchema).map((s) => s.name)],
      );
    }
    await installPluginInTransaction(client, {
      ...owner,
      manifest: release.manifest,
      component,
      configuration,
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function marketplaceAction(
  withClient: ClientScope,
  owner: Owner,
  form: FormData,
  runtime: { host: PluginHostConnection | null; encryptionKey: string | null },
) {
  const installed = await withClient((client) => listPluginInstallations(client, owner));
  const intent = form.get("intent");
  if (intent === "install") {
    const release = (await marketplaceCatalog()).find(
      (r) => r.manifest.id === form.get("pluginId"),
    );
    if (
      !release ||
      !sourcePlugin(release.manifest) ||
      marketplaceReleaseKey(release) !== form.get("releaseKey")
    )
      invalid("Release changed. Review its permissions again.", 409);
    const component = await downloadMarketplaceComponent(release);
    return withClient((client) => installReviewed(client, owner, release, component));
  }
  const installation = installed.find(
    (i) => i.id === form.get("installationId") && sourcePlugin(i.manifest),
  );
  if (!installation) invalid("Unknown plugin installation.", 404);
  const target = {
    ...owner,
    installationId: installation.id,
    collectionId: String(form.get("collectionId") ?? ""),
  };
  if (intent === "uninstall")
    return withClient((client) => removePluginInstallation(client, target));
  if (intent === "revoke") return withClient((client) => revokePluginCollection(client, target));
  if (intent === "configure") {
    if (!runtime.encryptionKey) invalid("Plugin secret storage is unavailable.", 503);
    const secrets = formValues(fields(installation.manifest.secretSchema), form, "secret:");
    const configuration = formValues(
      fields(installation.manifest.configurationSchema),
      form,
      "config:",
    );
    const encryptionKey = runtime.encryptionKey;
    await withClient((client) =>
      configurePluginInstallation(client, { ...target, secrets, configuration, encryptionKey }),
    );
    return;
  }
  if (!runtime.host || !runtime.encryptionKey) invalid("Plugin runtime is unavailable.", 503);
  const grant = await withClient(async (client) => {
    if (intent === "grant") {
      if (form.get("grantKey") !== consentKey(installation))
        invalid("The plugin changed. Review the grant again.", 409);
      return grantPluginCollection(client, {
        ...target,
        digest: installation.artifactDigest,
        manifest: installation.manifest,
      });
    }
    if (intent !== "sync") invalid("Unknown marketplace action.");
    const grants = await listPluginCollectionGrants(client, owner.workspaceId);
    return grants.find(
      (g) => g.installationId === target.installationId && g.collectionId === target.collectionId,
    );
  });
  if (!grant) invalid("Collection grant unavailable.", 404);
  await syncPluginCollection(withClient, grant, {
    host: runtime.host,
    encryptionKey: runtime.encryptionKey,
  });
}
