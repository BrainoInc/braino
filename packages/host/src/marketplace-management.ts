import { createHash } from "node:crypto";
import { type PoolClient, withClient as defaultClientScope } from "@braino/db";
import { type PluginManifest, pluginConfigurationChoices } from "@braino/plugin-runtime";
import type { ClientScope } from "./client-scope.js";
import { listingRecordMap } from "./collection-adding.js";
import { collectionCatalog } from "./collection-catalog.js";
import {
  type MarketplaceRelease,
  downloadMarketplaceComponent,
  marketplaceCatalog,
} from "./marketplace-catalog.js";
import { marketplaceStatistics } from "./marketplace-statistics.js";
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

type PullPage = (cursor: string | null) => Promise<unknown>;
import {
  activateWorkspaceModelPlugin,
  listWorkspaceModelPlugins,
  verifyWorkspaceModelPlugin,
} from "./workspace-model-plugins.js";

type Owner = { workspaceId: string; userId: string };
// A managed host installs and verifies the workspace providers outside the web process.
export function providersManaged() {
  return process.env.BRAINO_MANAGED_PROVIDERS === "1";
}

function marketplaceCapability(manifest: Readonly<PluginManifest>) {
  // Sending mail is reserved for the email providers Braino ships.
  if (manifest.permissions.smtp) return null;
  if (Object.keys(manifest.capabilities).length !== 1) return null;
  if (manifest.capabilities["source.pull"] === 1) return "source.pull";
  if (
    !providersManaged() &&
    manifest.capabilities["chat.complete"] === 1 &&
    fields(manifest.configurationSchema).some((f) => f.name === "model")
  )
    return "chat.complete";
  return null;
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
    defaultValue: typeof value?.default === "string" ? value.default : undefined,
    required: Array.isArray(schema?.required) && schema.required.includes(name),
  }));
}

async function compatibleReleases() {
  try {
    const releases = (await marketplaceCatalog()).filter((r) => marketplaceCapability(r.manifest));
    return { releases, catalogUnavailable: false };
  } catch {
    return { releases: [], catalogUnavailable: true };
  }
}

function listingDetails(manifest: Readonly<PluginManifest>, release?: MarketplaceRelease) {
  return {
    id: manifest.id,
    name: manifest.name,
    description: release?.description,
    publisher: release?.publisher,
    issuesUrl: release?.issuesUrl,
    listing: release?.listing,
    availableVersion: release?.manifest.version,
    network: release?.manifest.permissions.network ?? manifest.permissions.network,
    capabilities: Object.keys(manifest.capabilities),
    settings: fields(manifest.configurationSchema),
    secrets: fields(manifest.secretSchema),
  };
}

/** Public discovery exposes release metadata and aggregate statistics only. */
export async function publicMarketplaceDirectory(withClient: ClientScope = defaultClientScope) {
  const { releases, catalogUnavailable } = await compatibleReleases();
  const statistics = await marketplaceStatistics(
    withClient,
    releases.map((r) => r.manifest.id),
  );
  return {
    catalogUnavailable,
    collections: [],
    plugins: releases.map((release) => ({
      ...listingDetails(release.manifest, release),
      statistics: statistics(release.manifest.id),
      releaseKey: null,
      expandedAccess: false,
      grants: [],
      configuration: {},
    })),
  };
}

export async function marketplaceView(withClient: ClientScope, owner: Owner) {
  const local = await withClient(async (client) => {
    const installed = (await listPluginInstallations(client, owner)).filter((i) =>
      marketplaceCapability(i.manifest),
    );
    const grants = await listPluginCollectionGrants(client, owner.workspaceId);
    const collections = await client.query<{ id: string; handle: string }>(
      "SELECT id, handle FROM collections WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY handle",
      [owner.workspaceId],
    );
    const models = await listWorkspaceModelPlugins(client, owner.workspaceId);
    return { installed, grants, collections: collections.rows, models };
  });
  const { releases, catalogUnavailable } = await compatibleReleases();
  const ids = [
    ...new Set([
      ...releases.map((r) => r.manifest.id),
      ...local.installed.map((i) => i.manifest.id),
    ]),
  ];
  const statistics = await marketplaceStatistics(withClient, ids);
  return {
    collections: local.collections,
    catalogUnavailable,
    plugins: ids.map((id) => {
      const installation = local.installed.find((i) => i.manifest.id === id);
      const release = releases.find(
        (r) =>
          r.manifest.id === id &&
          (!installation ||
            marketplaceCapability(r.manifest) === marketplaceCapability(installation.manifest)),
      );
      const manifest = installation?.manifest ?? release?.manifest;
      if (!manifest) throw new Error("Plugin listing unavailable.");
      const model = local.models.find((m) => m.installationId === installation?.id);
      return {
        ...listingDetails(manifest, release),
        statistics: statistics(id),
        workspaceRating: installation?.workspaceRating ?? null,
        version: installation?.manifest.version,
        releaseKey:
          release &&
          (!installation ||
            installation.artifactDigest !== release.digest ||
            installation.manifest.version !== release.manifest.version)
            ? marketplaceReleaseKey(release)
            : null,
        expandedAccess: Boolean(
          installation && release && expandsPluginAccess(installation.manifest, release.manifest),
        ),
        grantKey: installation && consentKey(installation),
        installedNetwork: installation?.manifest.permissions.network,
        releaseSecrets:
          release && fields(release.manifest.secretSchema).map((field) => field.label),
        installationId: installation?.id,
        active: model?.active ?? false,
        verified: model?.verified ?? false,
        configuration: installation?.configuration ?? {},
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
  requestedModel: unknown,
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
    const capability = marketplaceCapability(release.manifest);
    if (previous && marketplaceCapability(previous.manifest) !== capability)
      invalid("That identifier belongs to another installed plugin.", 409);
    const allowedSettings = new Set(
      fields(release.manifest.configurationSchema).map((s) => s.name),
    );
    const configuration = Object.fromEntries(
      Object.entries(previous?.configuration ?? {}).filter(([key]) => allowedSettings.has(key)),
    );
    if (capability === "chat.complete") {
      const model =
        configuration.model ||
        (typeof requestedModel === "string" && requestedModel.trim()) ||
        pluginConfigurationChoices(release.manifest, "model").default;
      if (!model) invalid("Choose a model before installing the chat provider.");
      configuration.model = model;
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
      !marketplaceCapability(release.manifest) ||
      marketplaceReleaseKey(release) !== form.get("releaseKey")
    )
      invalid("Release changed. Review its permissions again.", 409);
    const component = await downloadMarketplaceComponent(release);
    return withClient((client) =>
      installReviewed(client, owner, release, component, form.get("config:model")),
    );
  }
  const installation = installed.find(
    (i) => i.id === form.get("installationId") && marketplaceCapability(i.manifest),
  );
  if (!installation) invalid("Unknown plugin installation.", 404);
  const capability = marketplaceCapability(installation.manifest);
  const target = {
    ...owner,
    installationId: installation.id,
    collectionId: String(form.get("collectionId") ?? ""),
  };
  if (intent === "rate") {
    const rating = form.get("rating");
    if (typeof rating !== "string" || !/^[1-5]$/.test(rating))
      invalid("Choose a rating between 1 and 5.");
    const changed = await withClient((client) =>
      client.query(
        `UPDATE plugin_installations i SET workspace_rating = $4
        WHERE i.workspace_id = $1 AND i.id = $2
          AND EXISTS (SELECT 1 FROM workspace_users u WHERE u.workspace_id=i.workspace_id AND u.user_id=$3 AND u.role='owner')
        RETURNING i.id`,
        [owner.workspaceId, installation.id, owner.userId, Number(rating)],
      ),
    );
    if (!changed.rows.length) invalid("The workspace can no longer rate this installation.", 409);
    return;
  }
  if (intent === "uninstall")
    return withClient((client) => removePluginInstallation(client, target));
  if (intent === "configure") {
    if (!runtime.encryptionKey) invalid("Plugin secret storage is unavailable.", 503);
    const secrets = formValues(fields(installation.manifest.secretSchema), form, "secret:");
    const configuration = formValues(
      fields(installation.manifest.configurationSchema),
      form,
      "config:",
    );
    const encryptionKey = runtime.encryptionKey;
    if (capability === "chat.complete" && !configuration.model)
      invalid("A chat provider requires a model.");
    await withClient((client) =>
      configurePluginInstallation(client, { ...target, secrets, configuration, encryptionKey }),
    );
    return;
  }
  if (capability === "chat.complete") {
    if (intent === "activate")
      return withClient((client) =>
        activateWorkspaceModelPlugin(client, { ...target, capability }),
      );
    if (intent !== "verify") invalid("Unknown chat provider action.");
    const { host, encryptionKey } = runtime;
    if (!host || !encryptionKey) invalid("Plugin runtime is unavailable.", 503);
    return withClient((client) =>
      verifyWorkspaceModelPlugin(client, { ...target, capability, host, encryptionKey }),
    );
  }
  if (intent === "revoke") return withClient((client) => revokePluginCollection(client, target));
  if (!runtime.host || !runtime.encryptionKey) invalid("Plugin runtime is unavailable.", 503);
  const grant = await withClient(async (client) => {
    if (intent === "grant") {
      if (form.get("grantKey") !== consentKey(installation))
        invalid("The plugin changed. Review the grant again.", 409);
      return grantPluginCollection(client, {
        ...target,
        digest: installation.artifactDigest,
        manifest: installation.manifest,
        records: await collectionRecords(client, target.collectionId, installation.manifest.id),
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

/**
 * What imports store each record type as in this collection: the map of the
 * listing it was added from, when that listing is filled by this plugin.
 * A collection made any other way keeps every document a Reference.
 */
async function collectionRecords(client: PoolClient, collectionId: string, pluginId: string) {
  const found = await client.query<{ listing_id: string | null }>(
    "SELECT data->>'listing_id' AS listing_id FROM collections WHERE id = $1",
    [collectionId],
  );
  const listingId = found.rows[0]?.listing_id;
  if (!listingId) return undefined;
  const { releases } = await collectionCatalog();
  const listing = releases.find((release) => release.collection.id === listingId)?.collection;
  return listing?.fillsFrom?.pluginId === pluginId ? listingRecordMap(listing) : undefined;
}

/**
 * Connect the app a marketplace collection fills from, in one step: install
 * its reviewed source plugin when the workspace hasn't (or has an older
 * release), save the keys and settings the person gave, let the plugin import
 * into this collection with the listing's map, and run the first import.
 * Braino's own collections connect through their native integrations instead.
 */
export async function connectCollectionApp(
  withClient: ClientScope,
  owner: Owner,
  input: {
    collectionId: string;
    secrets: Record<string, string>;
    configuration: Record<string, string>;
  },
  runtime:
    | { host: PluginHostConnection; encryptionKey: string }
    | (PullPage & { encryptionKey: string }),
) {
  const listingId = await withClient(async (client) => {
    const found = await client.query<{ listing_id: string | null }>(
      `SELECT data->>'listing_id' AS listing_id FROM collections
        WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL`,
      [input.collectionId, owner.workspaceId],
    );
    return found.rows[0]?.listing_id;
  });
  const listing = (await collectionCatalog()).releases.find(
    (release) => release.collection.id === listingId,
  )?.collection;
  const pluginId = listing?.fillsFrom?.pluginId;
  if (!listing || !pluginId || listing.template)
    invalid("This collection doesn't fill from a marketplace app.", 409);
  const release = (await marketplaceCatalog()).find((r) => r.manifest.id === pluginId);
  if (!release || marketplaceCapability(release.manifest) !== "source.pull")
    invalid("The app this collection fills from isn't in the marketplace.", 409);
  const current = (await withClient((client) => listPluginInstallations(client, owner))).find(
    (installation) => installation.manifest.id === pluginId,
  );
  if (!current || current.artifactDigest !== release.digest) {
    const component = await downloadMarketplaceComponent(release);
    await withClient((client) => installReviewed(client, owner, release, component, undefined));
  }
  const grant = await withClient(async (client) => {
    const installation = (await listPluginInstallations(client, owner)).find(
      (i) => i.manifest.id === pluginId,
    );
    if (!installation) invalid("The app couldn't be installed.", 409);
    await configurePluginInstallation(client, {
      ...owner,
      installationId: installation.id,
      secrets: input.secrets,
      configuration: input.configuration,
      encryptionKey: runtime.encryptionKey,
    });
    return grantPluginCollection(client, {
      ...owner,
      installationId: installation.id,
      collectionId: input.collectionId,
      digest: installation.artifactDigest,
      manifest: installation.manifest,
      records: listingRecordMap(listing),
    });
  });
  return syncPluginCollection(
    withClient,
    grant,
    typeof runtime === "function"
      ? runtime
      : { host: runtime.host, encryptionKey: runtime.encryptionKey },
  );
}

/**
 * What a marketplace collection's app needs before it can connect: the
 * settings and keys its source plugin asks for. Null for a collection that
 * doesn't fill from a marketplace app, or whose app isn't listed now.
 */
export async function collectionAppNeeds(listing: {
  template?: string;
  fillsFrom?: { pluginId: string };
}) {
  if (listing.template || !listing.fillsFrom) return null;
  const pluginId = listing.fillsFrom.pluginId;
  const release = (await marketplaceCatalog()).find((r) => r.manifest.id === pluginId);
  if (!release || marketplaceCapability(release.manifest) !== "source.pull") return null;
  return {
    settings: fields(release.manifest.configurationSchema),
    secrets: fields(release.manifest.secretSchema),
  };
}
