import type { PoolClient } from "@braino/db";
import type { ConnectorDocument, PluginManifest } from "@braino/plugin-runtime";
import { generateUlid } from "@braino/shared";
import type { ClientScope } from "./client-scope.js";
import { runConnectorSync } from "./connectors.js";
import { PluginInstallationError, requireWorkspacePluginOwner } from "./plugin-installations.js";
import { type PluginHostConnection, invokePlugin } from "./plugin-invocation.js";

type Owner = { workspaceId: string; userId: string };
type Target = Owner & { installationId: string; collectionId: string };
export interface PluginCollectionGrant {
  connectionId: string;
  installationId: string;
  collectionId: string;
  workspaceId: string;
  authorization: string;
}

const grantColumns = `s.id AS "connectionId", s.plugin_installation_id AS "installationId",
  s.collection_id AS "collectionId", s.workspace_id AS "workspaceId", s.config->>'authorization' AS authorization`;

/** How a plugin's record types become the collection's records: node type and kind. */
export type PluginRecordMap = Record<string, { nodeType: string; kind?: string }>;

export async function grantPluginCollection(
  client: PoolClient,
  target: Target & {
    digest: string;
    manifest: Readonly<PluginManifest>;
    /** From the collection listing the collection was added from; none keeps every document a Reference. */
    records?: PluginRecordMap | undefined;
  },
) {
  await requireWorkspacePluginOwner(client, target.workspaceId, target.userId);
  const result = await client.query<PluginCollectionGrant>(
    `INSERT INTO connector_connections AS s
       (id, workspace_id, provider, source_id, source_name, collection_id, created_by_user_id, plugin_installation_id, config)
     SELECT $1, i.workspace_id, i.manifest->>'id', i.id, i.manifest->>'name', c.id, $2, i.id,
            jsonb_build_object('authorization', $3::text) || $9::jsonb
       FROM plugin_installations i JOIN collections c ON c.workspace_id=i.workspace_id
      WHERE i.id=$4 AND i.workspace_id=$5 AND i.enabled AND i.manifest->'capabilities' ? 'source.pull'
        AND c.id=$6 AND c.deleted_at IS NULL AND i.artifact_digest=$7 AND i.manifest=$8::jsonb
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(COALESCE(i.manifest->'secretSchema'->'required','[]'::jsonb)) AS required(name)
          WHERE NOT EXISTS (SELECT 1 FROM plugin_installation_secrets sec WHERE sec.installation_id=i.id AND sec.name=required.name)
        ) FOR SHARE OF i,c
     ON CONFLICT (plugin_installation_id, collection_id) WHERE plugin_installation_id IS NOT NULL
     DO UPDATE SET active=true, config=CASE WHEN s.active THEN s.config ELSE EXCLUDED.config END
     RETURNING ${grantColumns}`,
    [
      `connector_${generateUlid()}`,
      target.userId,
      generateUlid(),
      target.installationId,
      target.workspaceId,
      target.collectionId,
      target.digest,
      JSON.stringify(target.manifest),
      JSON.stringify(target.records ? { records: target.records } : {}),
    ],
  );
  const grant = result.rows[0];
  if (!grant)
    throw new PluginInstallationError(
      "Collection or installation unavailable.",
      "grant_unavailable",
      404,
    );
  return grant;
}

export async function revokePluginCollection(client: PoolClient, target: Target) {
  await requireWorkspacePluginOwner(client, target.workspaceId, target.userId);
  await client.query(
    `UPDATE connector_connections SET active=false, sync_token=NULL, sync_started_at=NULL
      WHERE workspace_id=$1 AND plugin_installation_id=$2 AND collection_id=$3`,
    [target.workspaceId, target.installationId, target.collectionId],
  );
}

export async function listPluginCollectionGrants(client: PoolClient, workspaceId?: string) {
  const result = await client.query<PluginCollectionGrant>(
    `SELECT ${grantColumns} FROM connector_connections s
       JOIN plugin_installations i ON i.id=s.plugin_installation_id AND i.enabled
       JOIN collections c ON c.id=s.collection_id AND c.workspace_id=s.workspace_id AND c.deleted_at IS NULL
      WHERE s.active AND ($1::text IS NULL OR s.workspace_id=$1)
      ORDER BY s.last_synced_at ASC NULLS FIRST, s.id`,
    [workspaceId ?? null],
  );
  return result.rows;
}

type PullPage = (cursor: string | null) => Promise<unknown>;
type Runtime = { host: PluginHostConnection; encryptionKey: string };

function sourcePage(raw: unknown): { documents: ConnectorDocument[]; nextCursor: string | null } {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("documents" in raw) ||
    !Array.isArray(raw.documents) ||
    !("nextCursor" in raw) ||
    !(raw.nextCursor === null || (typeof raw.nextCursor === "string" && raw.nextCursor.length > 0))
  ) {
    throw new Error("Invalid source.pull page.");
  }
  for (const doc of raw.documents) {
    if (
      !doc ||
      typeof doc !== "object" ||
      !["externalId", "url", "title", "content", "updatedAt"].every(
        (k) => typeof doc[k] === "string",
      )
    )
      throw new Error("Invalid source.pull document.");
  }
  return { documents: raw.documents, nextCursor: raw.nextCursor };
}

/** Check the live grant before every plugin invocation and again inside the database write. */
export async function syncPluginCollection(
  withClient: ClientScope,
  grant: PluginCollectionGrant,
  runtime: Runtime | PullPage,
) {
  async function authorize(client: PoolClient) {
    const found = await client.query(
      `SELECT 1 FROM connector_connections s
         JOIN plugin_installations i ON i.id=s.plugin_installation_id AND i.enabled
         JOIN collections c ON c.id=s.collection_id AND c.workspace_id=s.workspace_id AND c.deleted_at IS NULL
        WHERE s.id=$1 AND s.workspace_id=$2 AND s.plugin_installation_id=$3 AND s.collection_id=$4
          AND s.active AND s.config->>'authorization'=$5
        FOR SHARE OF s,i,c`,
      [
        grant.connectionId,
        grant.workspaceId,
        grant.installationId,
        grant.collectionId,
        grant.authorization,
      ],
    );
    if (!found.rows.length)
      throw new PluginInstallationError(
        "Collection grant is no longer active.",
        "grant_inactive",
        403,
      );
  }
  async function* documents() {
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const inputCursor: string | null = cursor;
      const output = await withClient(async (client) => {
        await authorize(client);
        return typeof runtime === "function"
          ? runtime(inputCursor)
          : invokePlugin(client, {
              ...runtime,
              workspaceId: grant.workspaceId,
              installationId: grant.installationId,
              capability: "source.pull",
              input: { cursor: inputCursor },
            });
      });
      const page = sourcePage(output);
      yield* page.documents;
      cursor = page.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size >= 10000))
        throw new Error("Invalid source.pull pagination.");
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  return runConnectorSync(withClient, grant.connectionId, authorize, documents);
}
