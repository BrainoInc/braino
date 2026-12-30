import { createHmac } from "node:crypto";
import type { PoolClient } from "@braino/db";
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";
import {
  installPlugin,
  removePluginInstallation,
  requireWorkspacePluginOwner,
} from "./plugin-installations.js";
import type { PluginHostConnection } from "./plugin-invocation.js";
import { type PluginTeamChatProvider, resolveTeamChatInstallation } from "./plugin-team-chat.js";

/**
 * Señor Braino in WhatsApp (product decision_01MAM59AC31H251VTREQ00GWB8).
 * Braino's own WhatsApp number lives in the Braino plugin gateway. An owner
 * here asks the gateway for a one-time code and posts it in a WhatsApp group
 * the number is in; that ties the group to this Braino. Nothing in this file
 * talks to WhatsApp: it only asks the gateway, and installs the plugin that
 * carries questions and answers once the group is tied.
 */

export const WHATSAPP_PLUGIN_ID = "braino.whatsapp";
const GATEWAY_TIMEOUT_MS = 15_000;

type Fetcher = typeof fetch;

export class WhatsAppConnectionError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "gateway_unavailable"
      | "whatsapp_offline"
      | "address_not_public"
      | "not_connected",
  ) {
    super(message);
  }
}

export type WhatsAppState =
  | { status: "disconnected" }
  | { status: "pending"; code: string; number: string; expiresAt: string }
  | { status: "connected"; installationId: string; groupName: string };

interface PairingRow {
  pairing_id: string;
  gateway_secret_sealed: string;
  code: string;
  number: string;
  expires_at: Date | string;
}

interface InstallationRow {
  id: string;
  configuration: Record<string, unknown> | null;
}

function signature(secret: string, body: string): string {
  return `v0=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

async function gatewayPost(
  fetcher: Fetcher,
  url: string,
  body: string,
  secret?: string,
): Promise<Response> {
  try {
    return await fetcher(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "x-braino-gateway-signature": signature(secret, body) } : {}),
      },
      body,
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
  } catch {
    throw new WhatsAppConnectionError(
      "Braino's WhatsApp service could not be reached. Try again in a minute.",
      "gateway_unavailable",
    );
  }
}

async function installation(
  client: PoolClient,
  workspaceId: string,
): Promise<InstallationRow | null> {
  const found = await client.query<InstallationRow>(
    `SELECT id, configuration FROM plugin_installations
      WHERE workspace_id = $1 AND manifest->>'id' = $2 AND enabled`,
    [workspaceId, WHATSAPP_PLUGIN_ID],
  );
  return found.rows[0] ?? null;
}

/** What the owner's page shows: nothing yet, a code to post, or the group. */
export async function getWhatsAppState(
  client: PoolClient,
  input: { workspaceId: string; now?: Date },
): Promise<WhatsAppState> {
  const connected = await installation(client, input.workspaceId);
  if (connected) {
    const name = connected.configuration?.group_name;
    return {
      status: "connected",
      installationId: connected.id,
      groupName: typeof name === "string" && name.trim() ? name : "WhatsApp group",
    };
  }
  const pending = await client.query<PairingRow>(
    `SELECT pairing_id, gateway_secret_sealed, code, number, expires_at
       FROM whatsapp_pairings WHERE workspace_id = $1 AND expires_at > $2`,
    [input.workspaceId, (input.now ?? new Date()).toISOString()],
  );
  const row = pending.rows[0];
  if (!row) return { status: "disconnected" };
  return {
    status: "pending",
    code: row.code,
    number: row.number,
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

/** An owner asks for a code to post in the WhatsApp group. */
export async function startWhatsAppPairing(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    /** This Braino's public address, which the gateway will deliver to. */
    instanceUrl: string;
    gatewayUrl: string;
    encryptionKey: string;
    fetcher?: Fetcher;
  },
): Promise<WhatsAppState> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  const response = await gatewayPost(
    input.fetcher ?? fetch,
    `${input.gatewayUrl}/v1/providers/whatsapp/pairings`,
    JSON.stringify({ instanceUrl: input.instanceUrl }),
  );
  if (response.status === 400) {
    throw new WhatsAppConnectionError(
      "WhatsApp needs this Braino to have a public HTTPS address.",
      "address_not_public",
    );
  }
  if (response.status === 503 || response.status === 404) {
    throw new WhatsAppConnectionError(
      "Braino's WhatsApp number is offline right now. Try again later.",
      "whatsapp_offline",
    );
  }
  const body = (await response.json().catch(() => null)) as {
    pairingId?: unknown;
    gatewaySecret?: unknown;
    code?: unknown;
    number?: unknown;
    expiresAt?: unknown;
  } | null;
  if (
    !response.ok ||
    typeof body?.pairingId !== "string" ||
    typeof body.gatewaySecret !== "string" ||
    typeof body.code !== "string" ||
    typeof body.number !== "string" ||
    typeof body.expiresAt !== "string"
  ) {
    throw new WhatsAppConnectionError(
      "Braino's WhatsApp service could not be reached. Try again in a minute.",
      "gateway_unavailable",
    );
  }
  await client.query(
    `INSERT INTO whatsapp_pairings
       (workspace_id, pairing_id, gateway_secret_sealed, code, number, expires_at,
        created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (workspace_id) DO UPDATE SET
       pairing_id = EXCLUDED.pairing_id,
       gateway_secret_sealed = EXCLUDED.gateway_secret_sealed,
       code = EXCLUDED.code,
       number = EXCLUDED.number,
       expires_at = EXCLUDED.expires_at,
       created_by_user_id = EXCLUDED.created_by_user_id,
       created_at = now()`,
    [
      input.workspaceId,
      body.pairingId,
      sealIntegrationSecret(body.gatewaySecret, input.encryptionKey),
      body.code,
      body.number,
      body.expiresAt,
      input.userId,
    ],
  );
  return { status: "pending", code: body.code, number: body.number, expiresAt: body.expiresAt };
}

/**
 * Asks the gateway whether the code has been posted in a group yet. Once it
 * has, the plugin is installed with the group's scoped secret and the code is
 * forgotten.
 */
export async function refreshWhatsAppPairing(
  client: PoolClient,
  input: {
    workspaceId: string;
    gatewayUrl: string;
    encryptionKey: string;
    manifest: unknown;
    component: Uint8Array;
    fetcher?: Fetcher;
  },
): Promise<WhatsAppState> {
  const found = await client.query<PairingRow & { created_by_user_id: string }>(
    `SELECT pairing_id, gateway_secret_sealed, code, number, expires_at, created_by_user_id
       FROM whatsapp_pairings WHERE workspace_id = $1`,
    [input.workspaceId],
  );
  const row = found.rows[0];
  if (!row) return getWhatsAppState(client, input);
  const secret = openIntegrationSecret(row.gateway_secret_sealed, input.encryptionKey);
  const response = await gatewayPost(
    input.fetcher ?? fetch,
    `${input.gatewayUrl}/v1/providers/whatsapp/pairings/${row.pairing_id}`,
    "{}",
    secret,
  );
  const body = (await response.json().catch(() => null)) as {
    status?: unknown;
    installationId?: unknown;
    groupName?: unknown;
  } | null;
  if (response.status === 404 || body?.status === "expired") {
    await client.query("DELETE FROM whatsapp_pairings WHERE workspace_id = $1", [
      input.workspaceId,
    ]);
    return { status: "disconnected" };
  }
  if (!response.ok) return getWhatsAppState(client, input);
  if (body?.status !== "linked" || typeof body.installationId !== "string") {
    return getWhatsAppState(client, input);
  }
  const groupName =
    typeof body.groupName === "string" && body.groupName.trim()
      ? body.groupName.trim()
      : "WhatsApp group";
  const installed = await installPlugin(client, {
    workspaceId: input.workspaceId,
    userId: row.created_by_user_id,
    manifest: input.manifest,
    component: input.component,
    configuration: {
      gateway_url: input.gatewayUrl,
      installation_id: body.installationId,
      group_name: groupName,
    },
    secrets: { gateway_secret: secret },
    encryptionKey: input.encryptionKey,
  });
  await client.query("DELETE FROM whatsapp_pairings WHERE workspace_id = $1", [input.workspaceId]);
  return { status: "connected", installationId: installed.id, groupName };
}

/** An owner drops a code they no longer want to post. */
export async function cancelWhatsAppPairing(
  client: PoolClient,
  input: { workspaceId: string; userId: string },
): Promise<void> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  await client.query("DELETE FROM whatsapp_pairings WHERE workspace_id = $1", [input.workspaceId]);
}

/**
 * An owner disconnects the group. The gateway is told first, so Braino's
 * number stops passing the group's questions here and leaves the group when
 * no other Braino is tied to it; only then is the plugin removed.
 */
export async function disconnectWhatsApp(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    encryptionKey: string;
    fetcher?: Fetcher;
  },
): Promise<void> {
  await requireWorkspacePluginOwner(client, input.workspaceId, input.userId);
  const found = await client.query<{
    id: string;
    configuration: Record<string, unknown> | null;
    sealed: string | null;
  }>(
    `SELECT i.id, i.configuration,
            (SELECT s.value_sealed FROM plugin_installation_secrets s
              WHERE s.installation_id = i.id AND s.name = 'gateway_secret') AS sealed
       FROM plugin_installations i
      WHERE i.workspace_id = $1 AND i.manifest->>'id' = $2`,
    [input.workspaceId, WHATSAPP_PLUGIN_ID],
  );
  const row = found.rows[0];
  if (!row) {
    throw new WhatsAppConnectionError("WhatsApp is not connected.", "not_connected");
  }
  const gateway = row.configuration?.gateway_url;
  const binding = row.configuration?.installation_id;
  if (row.sealed && typeof gateway === "string" && typeof binding === "string") {
    const body = JSON.stringify({ action: "disconnect" });
    const response = await gatewayPost(
      input.fetcher ?? fetch,
      `${gateway.replace(/\/+$/, "")}/v1/installations/${binding}/whatsapp`,
      body,
      openIntegrationSecret(row.sealed, input.encryptionKey),
    );
    // 404: the gateway already forgot this group, so there is nothing to undo.
    if (!response.ok && response.status !== 404) {
      throw new WhatsAppConnectionError(
        "Braino's WhatsApp service could not be reached, so the group is still connected. Try again in a minute.",
        "gateway_unavailable",
      );
    }
  }
  await removePluginInstallation(client, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    installationId: row.id,
    encryptionKey: input.encryptionKey,
  });
}

/** The WhatsApp plugin of a workspace, when a group is connected. */
export async function resolveWorkspaceWhatsAppPlugin(
  client: PoolClient,
  input: {
    workspaceId: string;
    encryptionKey: string;
    host: PluginHostConnection;
    fetcher?: Fetcher;
  },
): Promise<PluginTeamChatProvider | null> {
  const connected = await installation(client, input.workspaceId);
  if (!connected) return null;
  return resolveTeamChatInstallation(client, { ...input, installationId: connected.id });
}
