import { connectorPlugin } from "@braino/connector-plugins";
import { withClient } from "@braino/db";
import {
  connectConnector,
  getSingleWorkspaceState,
  getWorkspaceRole,
  syncConnectorConnection,
} from "@braino/host";
import {
  collectionAppNeeds,
  collectionCatalog,
  connectCollectionApp,
} from "@braino/host/marketplace";
import { msg } from "@braino/shared/i18n";
import { type AppWay, GITHUB_COLLECTIONS, type SetupApp } from "@braino/ui";
import { data, redirect } from "react-router";
import { getCurrentUser } from "./current-user.server";
import { beginOAuth } from "./integration-oauth.server";
import { pluginHostConnection, pluginSecretsKey } from "./model-setup.server";

// Import consent is independent of the Slack chat installation.
const native = [
  { template: "notion", provider: "notion", label: msg("Notion integration token") },
  { template: "slack", provider: "slack", label: msg("Slack bot token") },
  { template: "google-drive", provider: "google_drive", label: msg("Google service-account JSON") },
] as const;

/** The workspace owner behind a request to connect its apps; anyone else is turned away. */
export async function collectionAppsOwner(request: Request) {
  const user = await getCurrentUser(request);
  if (!user?.hasSecondFactor || !user.hasName) throw redirect("/");
  return withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    if (
      !state.initialized ||
      (await getWorkspaceRole(client, state.workspace.id, user.id)) !== "owner"
    )
      throw new Response("Owner access required", { status: 403 });
    return { workspaceId: state.workspace.id, userId: user.id };
  });
}

export async function loadCollectionApps(workspaceId: string): Promise<SetupApp[]> {
  const { releases } = await collectionCatalog();
  const { rows } = await withClient((c) =>
    c.query<{
      id: string;
      template: string | null;
      listing: string | null;
      status: NonNullable<SetupApp["status"]> | null;
    }>(
      `
 SELECT d.id,d.data->>'template_handle' AS template,d.data->>'listing_id' AS listing,
 (SELECT CASE WHEN bool_or(last_error IS NOT NULL) THEN 'failed'
 WHEN bool_or(sync_started_at IS NOT NULL) THEN 'syncing'
 WHEN bool_and(last_synced_at IS NOT NULL) THEN 'synced'
 WHEN count(*)>0 THEN 'connected' END
 FROM (SELECT last_error,sync_started_at,last_synced_at FROM connector_connections
 WHERE workspace_id=d.workspace_id AND collection_id=d.id AND active
 UNION ALL SELECT last_error,sync_started_at,last_synced_at FROM github_connections
 WHERE workspace_id=d.workspace_id AND active AND d.id IN (issues_collection_id,pull_requests_collection_id,code_collection_id)) s) AS status
 FROM collections d WHERE d.workspace_id=$1 AND d.visibility='private' AND d.deleted_at IS NULL ORDER BY d.created_at,d.id`,
      [workspaceId],
    ),
  );
  const apps: SetupApp[] = [];
  for (const row of rows) {
    const item = releases.find(({ collection: c }) =>
      row.listing ? c.id === row.listing : row.template && c.template === row.template,
    )?.collection;
    if (!item?.fillsFrom) continue;
    const app = item.fillsFrom.app;
    const connector = native.find((c) => c.template === row.template);
    let way: AppWay;
    if (GITHUB_COLLECTIONS.includes(item.id)) {
      const github = apps.find((x) => x.way.kind === "github");
      if (github) {
        github.fills.push(item.name);
        github.connected &&= !!row.status;
        if (row.status === "failed") github.status = "failed";
        else if (!github.connected) github.status = "connected";
        continue;
      }
      way = { kind: "github" };
    } else if (connector) {
      way = {
        kind: "keys",
        collectionId: row.id,
        fields: [
          { name: "secret:credential", label: connector.label, secret: true, required: true },
        ],
      };
    } else {
      const needs = await collectionAppNeeds(item);
      if (!needs) continue;
      way = {
        kind: "keys",
        collectionId: row.id,
        pluginId: needs.pluginId,
        fields: [
          ...needs.secrets.map((f) => ({ ...f, name: `secret:${f.name}`, secret: true })),
          ...needs.settings.map((f) => ({ ...f, name: `config:${f.name}`, secret: false })),
        ].map(({ name, label, required, secret }) => ({ name, label, required, secret })),
      };
    }
    apps.push({
      app,
      fills: [item.name],
      way,
      connected: !!row.status,
      ...(row.status ? { status: row.status } : {}),
      ...(connector ? { provider: connector.provider } : {}),
    });
  }
  return apps;
}

export async function connectApp(
  owner: { workspaceId: string; userId: string },
  form: FormData,
  back: string,
  request: Request,
) {
  const collectionId = String(form.get("collectionId") ?? "");
  const entry = (await loadCollectionApps(owner.workspaceId)).find(
    (a) => a.way.kind === "keys" && a.way.collectionId === collectionId,
  );
  if (!entry || entry.way.kind !== "keys")
    throw new Response("Unknown collection", { status: 400 });
  if (entry.connected && entry.status !== "failed") return redirect(back);
  if (form.has("oauth")) {
    if (entry.provider)
      return beginOAuth(request, owner, form, {
        kind: "native",
        id: entry.provider,
        collectionId,
        back,
      });
    if (entry.way.pluginId)
      return beginOAuth(request, owner, form, {
        kind: "collection",
        id: entry.way.pluginId,
        collectionId,
        back,
      });
    throw new Response("Unknown connection", { status: 400 });
  }
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  const fail = (runtime: boolean) =>
    data({ failed: collectionId, runtime }, { status: runtime ? 503 : 502 });
  if (!encryptionKey) return fail(true);
  try {
    if (entry.provider) {
      const { adapter } = connectorPlugin(entry.provider);
      const result = await connectConnector(withClient, {
        ...owner,
        collectionId,
        adapter,
        credential: String(form.get("secret:credential") ?? ""),
        encryptionKey,
      });
      await syncConnectorConnection(withClient, {
        userId: owner.userId,
        connectionId: result.id,
        encryptionKey,
        adapter,
      });
    } else {
      if (!host) return fail(true);
      const fields = entry.way.fields;
      const values = (prefix: string) =>
        Object.fromEntries(
          fields.flatMap(({ name }) => {
            const value = String(form.get(name) ?? "").trim();
            return name.startsWith(prefix) && value ? [[name.slice(prefix.length), value]] : [];
          }),
        );
      await connectCollectionApp(
        withClient,
        owner,
        { collectionId, secrets: values("secret:"), configuration: values("config:") },
        { host, encryptionKey },
      );
    }
  } catch {
    return fail(false);
  }
  return redirect(back);
}
