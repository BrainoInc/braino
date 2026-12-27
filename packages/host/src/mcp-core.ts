import { createHash, randomBytes } from "node:crypto";
import { type PoolClient, recordQueryEvent } from "@braino/db";
import { generateUlid } from "@braino/shared";

const MCP_CLIENT_ID = "braino_self_hosted_tokens";
const TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface McpPrincipal {
  userId: string;
  workspaceId: string;
  role: "owner" | "writer" | "reader";
  label: string | null;
  /** No token for this person has been used in this workspace yet. */
  firstConnection?: boolean;
}

export interface McpTokenSummary {
  tokenId: string;
  label: string | null;
  expiresAt: string;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

export async function createMcpToken(
  client: PoolClient,
  input: { workspaceId: string; userId: string; label: string },
): Promise<{ accessToken: string; tokenId: string; expiresAt: string }> {
  const membership = await client.query<{ role: McpPrincipal["role"] }>(
    "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
    [input.workspaceId, input.userId],
  );
  const role = membership.rows[0]?.role;
  if (!role) throw new Error("Workspace membership is required to create an MCP token.");
  const label = input.label.trim().slice(0, 100) || "MCP client";
  const accessToken = `braino_at_${randomBytes(32).toString("base64url")}`;
  const tokenId = digest(accessToken);
  const expiresAt = new Date(Date.now() + TOKEN_LIFETIME_MS).toISOString();

  await client.query("BEGIN");
  try {
    await client.query(
      `INSERT INTO oauth_clients
         (client_id, client_name, redirect_uris, grant_types, response_types)
       VALUES ($1, 'Braino self-hosted MCP tokens', ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[])
       ON CONFLICT (client_id) DO NOTHING`,
      [MCP_CLIENT_ID],
    );
    await client.query(
      `INSERT INTO oauth_access_tokens
         (token, client_id, user_id, token_name, granted_collection_ids,
          granted_workspace_ids, granted_workspace_roles, granted_workspace_write_types,
          grant_type, expires_at)
       VALUES ($1, $2, $3, $4, ARRAY[]::text[], ARRAY[$5]::text[], $6::jsonb, $7::jsonb,
               'regular', $8)`,
      [
        tokenId,
        MCP_CLIENT_ID,
        input.userId,
        label,
        input.workspaceId,
        JSON.stringify({ [input.workspaceId]: role }),
        JSON.stringify({ [input.workspaceId]: role === "reader" ? [] : ["*"] }),
        expiresAt,
      ],
    );
    await client.query("COMMIT");
    return { accessToken, tokenId, expiresAt };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function authenticateMcpToken(
  client: PoolClient,
  accessToken: string,
  expectedResource?: string,
): Promise<McpPrincipal | null> {
  if (!accessToken.startsWith("braino_at_")) return null;
  const tokenId = digest(accessToken);
  const found = await client.query<{
    user_id: string;
    workspace_id: string;
    role: McpPrincipal["role"];
    label: string | null;
    first_connection: boolean;
  }>(
    `SELECT t.user_id, t.granted_workspace_ids[1] AS workspace_id,
            wu.role, t.token_name AS label,
            CASE WHEN t.last_used_at IS NULL THEN NOT EXISTS (
              SELECT 1 FROM oauth_access_tokens previous
              WHERE previous.user_id=t.user_id AND previous.last_used_at IS NOT NULL
                AND wu.workspace_id=ANY(previous.granted_workspace_ids)
            ) ELSE false END AS first_connection
       FROM oauth_access_tokens t
       JOIN workspace_users wu
         ON wu.user_id = t.user_id
        AND wu.workspace_id = t.granted_workspace_ids[1]
      WHERE t.token = $1 AND NOT t.revoked AND t.expires_at > now()
        AND cardinality(t.granted_workspace_ids) = 1
        AND (
          (t.client_id = $3 AND t.resource IS NULL AND t.scope IS NULL)
          OR ($2::text IS NOT NULL AND t.resource = $2 AND t.scope = 'braino:mcp')
        )`,
    [tokenId, expectedResource ?? null, MCP_CLIENT_ID],
  );
  const row = found.rows[0];
  if (!row) return null;
  await client.query("UPDATE oauth_access_tokens SET last_used_at = now() WHERE token = $1", [
    tokenId,
  ]);
  return {
    userId: row.user_id,
    workspaceId: row.workspace_id,
    role: row.role,
    label: row.label,
    firstConnection: row.first_connection,
  };
}

export async function listMcpTokens(
  client: PoolClient,
  input: { workspaceId: string; userId: string },
): Promise<McpTokenSummary[]> {
  const found = await client.query<{
    token: string;
    token_name: string | null;
    expires_at: Date | string;
    created_at: Date | string;
    last_used_at: Date | string | null;
    revoked: boolean;
  }>(
    `WITH ranked AS (
       SELECT token, token_name, expires_at, created_at, last_used_at, revoked,
              row_number() OVER (
                PARTITION BY CASE
                  WHEN client_id = $3 THEN token
                  ELSE client_id
                END
                ORDER BY created_at DESC
              ) AS position
         FROM oauth_access_tokens
        WHERE user_id = $1 AND $2 = ANY(granted_workspace_ids)
     )
     SELECT token, token_name, expires_at, created_at, last_used_at, revoked
       FROM ranked
      WHERE position = 1
      ORDER BY created_at DESC`,
    [input.userId, input.workspaceId, MCP_CLIENT_ID],
  );
  const iso = (value: Date | string) =>
    value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  return found.rows.map((row) => ({
    tokenId: row.token,
    label: row.token_name,
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at),
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
    revoked: row.revoked,
  }));
}

export async function revokeMcpToken(
  client: PoolClient,
  input: { tokenId: string; userId: string },
): Promise<void> {
  await client.query("BEGIN");
  try {
    const found = await client.query<{ client_id: string }>(
      "SELECT client_id FROM oauth_access_tokens WHERE token = $1 AND user_id = $2",
      [input.tokenId, input.userId],
    );
    const clientId = found.rows[0]?.client_id;
    if (!clientId || clientId === MCP_CLIENT_ID) {
      await client.query(
        "UPDATE oauth_access_tokens SET revoked = true WHERE token = $1 AND user_id = $2",
        [input.tokenId, input.userId],
      );
    } else {
      await client.query(
        "UPDATE oauth_access_tokens SET revoked = true WHERE client_id = $1 AND user_id = $2",
        [clientId, input.userId],
      );
      await client.query(
        "UPDATE oauth_refresh_tokens SET revoked = true WHERE client_id = $1 AND user_id = $2",
        [clientId, input.userId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export interface BriefRecord {
  id: string;
  collection_handle: string;
  node_type: string;
  lifecycle: string;
  title: string;
  excerpt: string;
  updated_at: string;
}

export interface WorkspaceBrief {
  brief_id: string;
  result_id: string;
  model: "none";
  workspace: { id: string; handle: string; name: string; constitution: string };
  about: string;
  touching: string[];
  summary: string;
  must_obey: BriefRecord[];
  decided: BriefRecord[];
  in_motion: BriefRecord[];
  background: BriefRecord[];
  display: { found: string };
}

export async function createWorkspaceBrief(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    agentLabel?: string | null;
    about: string;
    touching?: string[];
    limit?: number;
  },
): Promise<WorkspaceBrief> {
  const about = input.about.trim();
  if (!about) throw new Error("Brief topic is required.");
  const touching = (input.touching ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
  const query = [about, ...touching].join(" ").slice(0, 2_000);
  const limit = Math.max(4, Math.min(50, Math.trunc(input.limit ?? 24)));
  const workspace = await client.query<{
    id: string;
    handle: string;
    name: string;
    constitution: string;
  }>(
    `SELECT w.id, w.handle, w.name, w.constitution
       FROM workspaces w
       JOIN workspace_users wu ON wu.workspace_id = w.id
      WHERE w.id = $1 AND wu.user_id = $2`,
    [input.workspaceId, input.userId],
  );
  const workspaceRow = workspace.rows[0];
  if (!workspaceRow) throw new Error("Workspace membership is required to create a brief.");

  const found = await client.query<BriefRecord>(
    `WITH search AS (SELECT websearch_to_tsquery('english', $2) AS terms)
     SELECT n.id, c.handle AS collection_handle, n.node_type, n.lifecycle,
            coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                     nullif(split_part(n.prose, E'\n', 1), ''), n.id) AS title,
            left(n.prose, 500) AS excerpt,
            n.updated_at::text
       FROM nodes n
       JOIN collections c ON c.id = n.collection_id AND c.deleted_at IS NULL
       JOIN search ON true
      WHERE c.workspace_id = $1
      ORDER BY
        (to_tsvector('english', concat_ws(' ', n.id, n.prose, n.locator,
          n.extra->>'title', n.extra->>'name')) @@ search.terms) DESC,
        ts_rank_cd(to_tsvector('english', concat_ws(' ', n.id, n.prose, n.locator,
          n.extra->>'title', n.extra->>'name')), search.terms) DESC,
        CASE n.node_type WHEN 'rule' THEN 0 WHEN 'decision' THEN 1 ELSE 2 END,
        n.updated_at DESC, n.id
      LIMIT $3`,
    [input.workspaceId, query, limit],
  );
  const policies = await client.query<BriefRecord>(
    `WITH search AS (SELECT websearch_to_tsquery('english', $2) AS terms)
     SELECT p.id, c.handle AS collection_handle, 'policy'::text AS node_type,
            p.lifecycle,
            coalesce(nullif(p.data->>'policy', ''), nullif(p.data->'predicate'->>'spec', ''),
                     p.id) AS title,
            left(p.data::text, 500) AS excerpt,
            p.updated_at::text
       FROM policies p
       JOIN collections c ON c.id = p.collection_id AND c.deleted_at IS NULL
       JOIN search ON true
      WHERE c.workspace_id = $1 AND p.lifecycle = 'active'
        AND to_tsvector('english', concat_ws(' ', p.data->>'policy',
              p.data->'predicate'->>'spec', p.data::text)) @@ search.terms
      ORDER BY ts_rank_cd(to_tsvector('english', concat_ws(' ', p.data->>'policy',
                 p.data->'predicate'->>'spec', p.data::text)), search.terms) DESC,
               p.updated_at DESC, p.id
      LIMIT 10`,
    [input.workspaceId, query],
  );
  const mustObey = [...policies.rows, ...found.rows.filter((row) => row.node_type === "rule")];
  const decided = found.rows.filter((row) => row.node_type === "decision");
  const moving = new Set(["action", "intent", "idea", "state", "eval"]);
  const inMotion = found.rows.filter((row) => moving.has(row.node_type));
  const background = found.rows.filter(
    (row) => row.node_type !== "rule" && row.node_type !== "decision" && !moving.has(row.node_type),
  );
  const briefId = `brief_${generateUlid()}`;
  const resultId = `result_${generateUlid()}`;
  const resultIds = [...policies.rows, ...found.rows].map((row) => row.id);
  await client.query(
    `INSERT INTO agent_results
       (id, actor, tool, query, result_ids, source, metadata, context)
     VALUES ($1, $2, 'braino_brief', $3, $4, 'mcp', $5::jsonb, $6::jsonb)`,
    [
      resultId,
      input.userId,
      about,
      resultIds,
      JSON.stringify({ brief_id: briefId, touching }),
      JSON.stringify({ model: "none", workspace_id: input.workspaceId }),
    ],
  );
  await recordQueryEvent(client, {
    workspaceId: input.workspaceId,
    actor: input.userId,
    source: "mcp",
    searchedRecords: true,
    metadata: {
      auth: "bearer",
      client: input.agentLabel?.trim() || "MCP client",
      brief_id: briefId,
      touching,
    },
  });
  const summary = `${resultIds.length} records selected from ${workspaceRow.name}; deterministic PostgreSQL ranking, no model used.`;
  return {
    brief_id: briefId,
    result_id: resultId,
    model: "none",
    workspace: workspaceRow,
    about,
    touching,
    summary,
    must_obey: mustObey,
    decided,
    in_motion: inMotion,
    background,
    display: { found: `Braino brief · ${resultIds.length} records · ${workspaceRow.handle}` },
  };
}

export async function recordBriefFeedback(
  client: PoolClient,
  input: {
    resultId: string;
    userId: string;
    relevant: boolean;
    betterAnswerFound: boolean;
    betterAnswer?: string;
    betterAnswerSource?: string;
  },
): Promise<void> {
  const updated = await client.query(
    `UPDATE agent_results
        SET relevant = $3, better_answer_found = $4,
            better_answer = $5, better_answer_source = $6, feedback_at = now()
      WHERE id = $1 AND actor = $2
      RETURNING id`,
    [
      input.resultId,
      input.userId,
      input.relevant,
      input.betterAnswerFound,
      input.betterAnswerFound ? (input.betterAnswer?.trim() ?? "") : "",
      input.betterAnswerFound ? (input.betterAnswerSource?.trim() ?? "") : "",
    ],
  );
  if (!updated.rows[0]) throw new Error("Brief result not found.");
}

/** One agent a person signed in to Braino for the workspace, as Connect your agents shows it. */
export interface ConnectedAgent {
  name: string;
  connectedAt: string;
  /** When it last wrote to the workspace as this person, if it has. */
  wroteAt: string | null;
}

/**
 * How `braino connect` names the token it makes for a computer (connect.json):
 * "braino connect · <computer>". Connect your agents lists those computers.
 */
export const COMPUTER_LABEL_PREFIX = "braino connect · ";

// The CLI signs in briefly to register a computer. Only an agent's own
// OAuth grant or a request using a key counts as an agent connection.
export async function getAgentConnection(client: PoolClient, workspaceId: string, userId: string) {
  const {
    rows: [status],
  } = await client.query<{ connected: boolean; computer: boolean }>(
    `SELECT bool_or(t.last_used_at IS NOT NULL OR (t.resource IS NOT NULL AND t.scope='braino:mcp')) AS connected,
            bool_or(t.client_id=$3 AND starts_with(t.token_name, $4)) AS computer
       FROM oauth_access_tokens t JOIN oauth_clients c ON c.client_id=t.client_id
      WHERE t.user_id=$1 AND $2=ANY(t.granted_workspace_ids)
        AND NOT t.revoked AND t.expires_at>now() AND c.client_name <> 'Braino CLI'`,
    [userId, workspaceId, MCP_CLIENT_ID, COMPUTER_LABEL_PREFIX],
  );
  return status.connected ? "connected" : status.computer ? "computer" : "waiting";
}

/** A computer `braino connect` set up, whose hook uses its token. */
export interface ConnectedComputer {
  id: string;
  name: string;
  lastUsedAt: string | null;
}

/** One agent the Braino hook briefs for a person, and when it last did. */
export interface HookedAgent {
  agent: string;
  briefedAt: string;
}

/**
 * What Connect your agents shows under each answer (ported from hosted
 * Braino's connected-agents): the agents this person signed in to Braino
 * through OAuth that still reach the workspace, each with when it last wrote
 * here (a personal assistant's test Log arriving says its setup worked), and
 * the agents the Braino hook has briefed for them. Tokens made on Agent
 * access or by `braino connect` are keys, not sign-ins, and are left out.
 */
export async function listConnectedAgents(
  client: PoolClient,
  input: { workspaceId: string; userId: string },
): Promise<{ agents: ConnectedAgent[]; hooks: HookedAgent[]; computers: ConnectedComputer[] }> {
  const iso = (value: Date | string) =>
    value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  const signedIn = await client.query<{
    name: string;
    connected_at: Date | string;
    wrote_at: Date | string | null;
  }>(
    `WITH connected AS (
       SELECT coalesce(nullif(t.token_name, ''), c.client_name, 'MCP client') AS name,
              max(t.created_at) AS connected_at
         FROM oauth_access_tokens t
         JOIN oauth_clients c ON c.client_id = t.client_id
        WHERE t.user_id = $1 AND $2 = ANY(t.granted_workspace_ids)
          AND NOT t.revoked AND t.expires_at > now()
          AND t.client_id <> $3 AND c.client_name <> 'Braino CLI'
        GROUP BY 1
     )
     SELECT connected.name, connected.connected_at,
            (SELECT max(s.recorded_at)
               FROM changesets s
               JOIN collections col ON col.id = s.collection_id
              WHERE col.workspace_id = $2 AND s.actor = $1
                AND s.metadata->>'client' = connected.name) AS wrote_at
       FROM connected
      ORDER BY connected.connected_at DESC`,
    [input.userId, input.workspaceId, MCP_CLIENT_ID],
  );
  const computers = await client.query<{
    token: string;
    token_name: string;
    last_used_at: Date | string | null;
  }>(
    `SELECT DISTINCT ON (token_name) token, token_name, last_used_at
       FROM oauth_access_tokens
      WHERE user_id = $1 AND $2 = ANY(granted_workspace_ids) AND client_id = $3
        AND NOT revoked AND expires_at > now() AND starts_with(token_name, $4)
      ORDER BY token_name, created_at DESC`,
    [input.userId, input.workspaceId, MCP_CLIENT_ID, COMPUTER_LABEL_PREFIX],
  );
  const hooks = await client.query<{ agent: string; briefed_at: Date | string }>(
    "SELECT agent, briefed_at FROM hook_briefings WHERE user_id = $1 ORDER BY briefed_at DESC",
    [input.userId],
  );
  return {
    agents: signedIn.rows.map((row) => ({
      name: row.name,
      connectedAt: iso(row.connected_at),
      wroteAt: row.wrote_at ? iso(row.wrote_at) : null,
    })),
    hooks: hooks.rows.map((row) => ({ agent: row.agent, briefedAt: iso(row.briefed_at) })),
    computers: computers.rows.map((row) => ({
      // The token's digest is its id on Agent access too; show only a prefix.
      id: row.token.slice(0, 12),
      name: row.token_name.slice(COMPUTER_LABEL_PREFIX.length),
      lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
    })),
  };
}
