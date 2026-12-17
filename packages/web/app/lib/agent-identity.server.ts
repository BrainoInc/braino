// Agent self-identity — powers GET /api/v1/whoami.json and the agent
// bootstrap's `principal`. Ported from hosted Braino
// (packages/web/app/lib/agent-identity.server.ts).
//
// "Levels of access" means what the *credential* can touch, not the raw
// person. A token here is one of this instance's MCP tokens: it reaches its
// one workspace, and every collection in it, at its own role (api-auth.server),
// so that is the one grant it lists. A cookie session (browser, no token)
// lists the person's full set: their workspace role, and each collection
// shared with them.
import { withClient } from "@braino/db";
import type { ApiPrincipal, ApiRole } from "./api-auth.server.js";
import { roleRank } from "./api-auth.server.js";

export interface IdentityGrant {
  scope: "workspace" | "collection";
  id: string;
  /** Workspace handle, or `workspace/handle` for a collection. */
  label: string;
  role: ApiRole;
}

export interface AgentCredentialIdentity {
  nickname: string;
  on_behalf_of_username: string;
  indicator_prefix: string;
}

export interface AgentDisplayIdentity {
  user_id: string;
  username: string;
  name: string;
  type: "person";
  credential: AgentCredentialIdentity | null;
  indicator_prefix: string;
}

export interface AgentIdentity extends AgentDisplayIdentity {
  grants: IdentityGrant[];
}

export function agentDisplayIdentity(principal: ApiPrincipal): AgentDisplayIdentity {
  const credential =
    principal.via === "token" ? credentialIdentity(principal, principal.tokenLabel) : null;
  return {
    user_id: principal.userId,
    username: principal.username,
    name: principal.name,
    type: "person",
    credential,
    indicator_prefix:
      credential?.indicator_prefix ?? `[🔮 Braino ${cleanIndicatorSegment(principal.name)}]`,
  };
}

export async function loadAgentIdentity(principal: ApiPrincipal): Promise<AgentIdentity> {
  const grants: IdentityGrant[] = [];
  if (principal.workspaceId && principal.workspaceHandle && principal.workspaceRole) {
    grants.push({
      scope: "workspace",
      id: principal.workspaceId,
      label: principal.workspaceHandle,
      role: principal.workspaceRole,
    });
  }
  if (principal.via === "session") {
    const shared = await withClient((client) =>
      client.query<{ id: string; label: string; role: ApiRole }>(
        `SELECT c.id, w.handle || '/' || c.handle AS label, cu.role
           FROM collection_users cu
           JOIN collections c ON c.id = cu.collection_id AND c.deleted_at IS NULL
           JOIN workspaces w ON w.id = c.workspace_id
          WHERE cu.user_id = $1`,
        [principal.userId],
      ),
    );
    for (const row of shared.rows) {
      // A collection grant below the workspace role adds nothing.
      if (roleRank(row.role) <= roleRank(principal.workspaceRole)) continue;
      grants.push({ scope: "collection", id: row.id, label: row.label, role: row.role });
    }
  }
  grants.sort((a, b) => a.label.localeCompare(b.label));
  return { ...agentDisplayIdentity(principal), grants };
}

function credentialIdentity(
  principal: ApiPrincipal,
  label: string | null,
): AgentCredentialIdentity {
  // Tokens carry their own human-visible label, named when they were made.
  const nickname = cleanIndicatorSegment(label || "MCP client");
  return {
    nickname,
    on_behalf_of_username: cleanUsername(principal.username),
    // the person by their name, as everything that names someone does
    indicator_prefix: `[🔮 Braino ${nickname} on behalf of ${cleanIndicatorSegment(principal.name)}]`,
  };
}

function cleanUsername(value: string): string {
  return cleanIndicatorSegment(value).replace(/^@+/, "");
}

function cleanIndicatorSegment(value: string): string {
  const clean = value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\[\]\r\n]+/g, "");
  return clean || "unknown";
}
