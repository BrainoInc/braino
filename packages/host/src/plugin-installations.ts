import { createHash } from "node:crypto";
import type { PoolClient } from "@braino/db";
import { type PluginManifest, parsePluginManifest } from "@braino/plugin-runtime";
import { generateUlid } from "@braino/shared";
import {
  revokeStoredGrant,
  sealIntegrationSecret as sealSecret,
} from "@braino/shared/integration-secret";

const MAX_COMPONENT_BYTES = 16 * 1024 * 1024;
const SECRET_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const INSTALLATION_COLUMNS =
  "id, workspace_id, manifest, artifact_digest, configuration, enabled, workspace_rating, created_at, updated_at";

export class PluginInstallationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "PluginInstallationError";
  }
}

interface InstallationRow {
  id: string;
  workspace_id: string;
  manifest: unknown;
  artifact_digest: string;
  configuration: unknown;
  enabled: boolean;
  workspace_rating: number | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface PluginInstallation {
  id: string;
  workspaceId: string;
  manifest: Readonly<PluginManifest>;
  artifactDigest: string;
  configuration: Readonly<Record<string, string>>;
  enabled: boolean;
  workspaceRating: number | null;
  createdAt: string;
  updatedAt: string;
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function jsonObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PluginInstallationError(`${label} must be an object.`, "configuration_invalid");
  }
  return value as Record<string, unknown>;
}

function serializedConfiguration(value: unknown): {
  configuration: Readonly<Record<string, string>>;
  serialized: string;
} {
  const configuration = jsonObject(value, "Plugin configuration");
  for (const value of Object.values(configuration)) {
    if (typeof value !== "string") {
      throw new PluginInstallationError(
        "Plugin configuration values must be strings.",
        "configuration_value_invalid",
      );
    }
  }
  return {
    configuration: configuration as Record<string, string>,
    serialized: JSON.stringify(configuration),
  };
}

function schemaKeys(schema: Readonly<Record<string, unknown>> | undefined): {
  keys: ReadonlySet<string>;
  additional: boolean;
} {
  if (!schema) return { keys: new Set(), additional: false };
  const properties = schema.properties;
  return {
    keys:
      properties && typeof properties === "object" && !Array.isArray(properties)
        ? new Set(Object.keys(properties))
        : new Set(),
    additional: schema.additionalProperties === true,
  };
}

function requireDeclaredKeys(
  values: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, unknown>> | undefined,
  kind: "configuration" | "secret",
): void {
  const allowed = schemaKeys(schema);
  for (const key of Object.keys(values)) {
    if (!allowed.additional && !allowed.keys.has(key)) {
      throw new PluginInstallationError(
        `Plugin ${kind} ${key} is not declared by the manifest.`,
        `${kind}_not_declared`,
      );
    }
  }
}

function validatedSecretChanges(
  value: unknown,
  schema: Readonly<Record<string, unknown>> | undefined,
): Record<string, string | null> {
  const secrets = jsonObject(value, "Plugin secrets") as Record<string, string | null>;
  requireDeclaredKeys(secrets, schema, "secret");
  for (const [name, secret] of Object.entries(secrets)) {
    if (!SECRET_NAME.test(name)) {
      throw new PluginInstallationError("Plugin secret name is invalid.", "secret_name_invalid");
    }
    if (secret !== null && (typeof secret !== "string" || secret.length === 0)) {
      throw new PluginInstallationError("Plugin secrets cannot be empty.", "secret_value_invalid");
    }
  }
  return secrets;
}

async function applySecretChanges(
  client: PoolClient,
  input: {
    installationId: string;
    userId: string;
    secrets: Readonly<Record<string, string | null>>;
    encryptionKey: string;
  },
): Promise<void> {
  for (const [name, value] of Object.entries(input.secrets)) {
    if (value === null) {
      await client.query(
        "DELETE FROM plugin_installation_secrets WHERE installation_id = $1 AND name = $2",
        [input.installationId, name],
      );
    } else {
      await client.query(
        `INSERT INTO plugin_installation_secrets
           (installation_id, name, value_sealed, updated_by_user_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (installation_id, name) DO UPDATE
           SET value_sealed = EXCLUDED.value_sealed,
               updated_by_user_id = EXCLUDED.updated_by_user_id,
               updated_at = now()`,
        [input.installationId, name, sealSecret(value, input.encryptionKey), input.userId],
      );
    }
  }
}

function installation(row: InstallationRow): PluginInstallation {
  const configuration = jsonObject(row.configuration, "Stored configuration");
  for (const value of Object.values(configuration)) {
    if (typeof value !== "string") {
      throw new PluginInstallationError(
        "Stored plugin configuration is invalid.",
        "configuration_invalid",
        500,
      );
    }
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    manifest: parsePluginManifest(row.manifest),
    artifactDigest: row.artifact_digest,
    configuration: Object.freeze({ ...(configuration as Record<string, string>) }),
    enabled: row.enabled,
    workspaceRating: row.workspace_rating,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function requireWorkspacePluginOwner(
  client: PoolClient,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const found = await client.query(
    `SELECT 1 FROM workspace_users
      WHERE workspace_id = $1 AND user_id = $2 AND role = 'owner'`,
    [workspaceId, userId],
  );
  if (!found.rows[0]) {
    throw new PluginInstallationError(
      "Only workspace owners can manage plugins.",
      "owner_required",
      403,
    );
  }
}

export interface PluginInstallationInput {
  workspaceId: string;
  userId: string;
  manifest: unknown;
  component: Uint8Array;
  configuration?: unknown;
  secrets?: Readonly<Record<string, string>>;
  encryptionKey?: string;
}

/**
 * Installs or updates one plugin and enables it. The caller owns the
 * transaction, so further changes can commit or roll back with the install.
 */
export async function installPluginInTransaction(
  client: PoolClient,
  input: PluginInstallationInput,
): Promise<PluginInstallation> {
  const manifest = parsePluginManifest(input.manifest);
  const configured = serializedConfiguration(input.configuration ?? {});
  requireDeclaredKeys(configured.configuration, manifest.configurationSchema, "configuration");
  const secrets = validatedSecretChanges(input.secrets ?? {}, manifest.secretSchema);
  if (Object.keys(secrets).length > 0 && !input.encryptionKey) {
    throw new PluginInstallationError(
      "An encryption key is required to install plugin secrets.",
      "encryption_key_required",
      500,
    );
  }
  if (input.component.byteLength === 0 || input.component.byteLength > MAX_COMPONENT_BYTES) {
    throw new PluginInstallationError(
      `Plugin artifacts must contain between 1 and ${MAX_COMPONENT_BYTES} bytes.`,
      "artifact_invalid",
    );
  }
  const artifactDigest = `sha256:${createHash("sha256").update(input.component).digest("hex")}`;
  const id = `plugin_installation_${generateUlid()}`;
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  await client.query(
    `INSERT INTO plugin_artifacts (digest, component)
     VALUES ($1, $2)
     ON CONFLICT (digest) DO NOTHING`,
    [artifactDigest, Buffer.from(input.component)],
  );
  const result = await client.query<InstallationRow>(
    `INSERT INTO plugin_installations
       (id, workspace_id, manifest, artifact_digest, configuration, enabled,
        created_by_user_id, updated_by_user_id)
     VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, true, $6, $6)
     ON CONFLICT (workspace_id, (manifest->>'id')) DO UPDATE
       SET manifest = EXCLUDED.manifest,
           artifact_digest = EXCLUDED.artifact_digest,
           configuration = EXCLUDED.configuration,
           enabled = true,
           verified_at = NULL,
           verified_embedding_dimensions = NULL,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_at = now()
     RETURNING ${INSTALLATION_COLUMNS}`,
    [
      id,
      input.workspaceId,
      JSON.stringify(manifest),
      artifactDigest,
      configured.serialized,
      input.userId,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new PluginInstallationError("Plugin installation failed.", "installation_failed", 500);
  }
  await applySecretChanges(client, {
    installationId: row.id,
    userId: input.userId,
    secrets,
    encryptionKey: input.encryptionKey ?? "",
  });
  return installation(row);
}

export async function installPlugin(
  client: PoolClient,
  input: PluginInstallationInput,
): Promise<PluginInstallation> {
  await client.query("BEGIN");
  try {
    const installed = await installPluginInTransaction(client, input);
    await client.query("COMMIT");
    return installed;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function listPluginInstallations(
  client: PoolClient,
  input: { workspaceId: string; userId: string },
): Promise<PluginInstallation[]> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  const result = await client.query<InstallationRow>(
    `SELECT ${INSTALLATION_COLUMNS}
       FROM plugin_installations
      WHERE workspace_id = $1
      ORDER BY manifest->>'name', id`,
    [input.workspaceId],
  );
  return result.rows.map(installation);
}

export async function setPluginInstallationEnabled(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    installationId: string;
    enabled: boolean;
  },
): Promise<PluginInstallation> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  const result = await client.query<InstallationRow>(
    `UPDATE plugin_installations
        SET enabled = $4,
            verified_at = CASE WHEN $4 THEN NULL ELSE verified_at END,
            verified_embedding_dimensions =
              CASE WHEN $4 THEN NULL ELSE verified_embedding_dimensions END,
            updated_by_user_id = $3,
            updated_at = now()
      WHERE workspace_id = $1 AND id = $2
      RETURNING ${INSTALLATION_COLUMNS}`,
    [input.workspaceId, input.installationId, input.userId, input.enabled],
  );
  const row = result.rows[0];
  if (!row) {
    throw new PluginInstallationError(
      "Plugin installation is unavailable.",
      "installation_unavailable",
      404,
    );
  }
  return installation(row);
}

/** Removes an inactive workspace plugin and lets its workspace-scoped secrets cascade. */
// Run only after the owner and the affected installation are locked and validated.
async function revokeInstallationGrants(
  client: PoolClient,
  id: string,
  key: string | null | undefined,
  changes?: Readonly<Record<string, string | null>>,
) {
  if (!key || (changes && !Object.keys(changes).length)) return;
  const stored = await client.query<{ name: string; value_sealed: string }>(
    "SELECT name,value_sealed FROM plugin_installation_secrets WHERE installation_id=$1",
    [id],
  );
  for (const { name, value_sealed } of stored.rows) {
    if (!changes || Object.hasOwn(changes, name))
      await revokeStoredGrant(value_sealed, key, changes?.[name]);
  }
}

export async function removePluginInstallation(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    installationId: string;
    encryptionKey?: string | null;
  },
): Promise<void> {
  await client.query("BEGIN");
  try {
    await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
    const found = await client.query<{ id: string }>(
      `SELECT id FROM plugin_installations
        WHERE workspace_id = $1 AND id = $2
        FOR UPDATE`,
      [input.workspaceId, input.installationId],
    );
    if (!found.rows[0]) {
      throw new PluginInstallationError(
        "Plugin installation is unavailable.",
        "installation_unavailable",
        404,
      );
    }
    const active = await client.query(
      `SELECT 1 FROM workspace_model_plugin_selections
        WHERE workspace_id = $1 AND installation_id = $2`,
      [input.workspaceId, input.installationId],
    );
    if (active.rows[0]) {
      throw new PluginInstallationError(
        "Select a replacement before removing the active plugin.",
        "active_plugin_removal",
        409,
      );
    }
    await revokeInstallationGrants(client, input.installationId, input.encryptionKey);
    await client.query("DELETE FROM plugin_installations WHERE id = $1", [input.installationId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function configurePluginInstallation(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    installationId: string;
    configuration: unknown;
    secrets: Readonly<Record<string, string | null>>;
    encryptionKey: string;
  },
): Promise<{ installation: PluginInstallation; secretNames: string[] }> {
  const configured = serializedConfiguration(input.configuration);
  const proposedSecrets = jsonObject(input.secrets, "Plugin secrets") as Record<
    string,
    string | null
  >;
  await client.query("BEGIN");
  try {
    await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
    const found = await client.query<InstallationRow>(
      `SELECT ${INSTALLATION_COLUMNS}
         FROM plugin_installations
        WHERE workspace_id = $1 AND id = $2
        FOR UPDATE`,
      [input.workspaceId, input.installationId],
    );
    const row = found.rows[0];
    if (!row) {
      throw new PluginInstallationError(
        "Plugin installation is unavailable.",
        "installation_unavailable",
        404,
      );
    }
    const manifest = parsePluginManifest(row.manifest);
    requireDeclaredKeys(configured.configuration, manifest.configurationSchema, "configuration");
    const secrets = validatedSecretChanges(proposedSecrets, manifest.secretSchema);
    await revokeInstallationGrants(client, input.installationId, input.encryptionKey, secrets);
    const updated = await client.query<InstallationRow>(
      `UPDATE plugin_installations
          SET configuration = $3::jsonb,
              verified_at = NULL,
              verified_embedding_dimensions = NULL,
              updated_by_user_id = $4,
              updated_at = now()
        WHERE workspace_id = $1 AND id = $2
        RETURNING ${INSTALLATION_COLUMNS}`,
      [input.workspaceId, input.installationId, configured.serialized, input.userId],
    );
    await applySecretChanges(client, {
      installationId: input.installationId,
      userId: input.userId,
      secrets,
      encryptionKey: input.encryptionKey,
    });
    const names = await client.query<{ name: string }>(
      "SELECT name FROM plugin_installation_secrets WHERE installation_id = $1 ORDER BY name",
      [input.installationId],
    );
    const installationRow = updated.rows[0];
    if (!installationRow) {
      throw new PluginInstallationError(
        "Plugin configuration failed.",
        "configuration_failed",
        500,
      );
    }
    const response = {
      installation: installation(installationRow),
      secretNames: names.rows.map((secret) => secret.name),
    };
    await client.query("COMMIT");
    return response;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function listPluginSecretNames(
  client: PoolClient,
  input: { workspaceId: string; userId: string; installationId: string },
): Promise<string[]> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  const found = await client.query<{ name: string }>(
    `SELECT s.name
       FROM plugin_installation_secrets s
       JOIN plugin_installations i ON i.id = s.installation_id
      WHERE i.workspace_id = $1 AND i.id = $2
      ORDER BY s.name`,
    [input.workspaceId, input.installationId],
  );
  return found.rows.map((row) => row.name);
}
