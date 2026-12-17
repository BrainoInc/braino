// Who a JSON API request is, and which collections it may read.
//
// Hosted Braino's /api/v1 JSON routes take either the browser's session
// cookie or `Authorization: Bearer <token>` (hosted's getCurrentPrincipalAsync
// and collection-access.server). Here the bearer is one of this instance's
// MCP tokens (`braino_at_…`, minted on /mcp-tokens or by the OAuth flow),
// authenticated exactly as /mcp authenticates it (authenticateMcpToken), so a
// token reaches what the MCP server lets it reach and no more: its one
// workspace, at the role its person holds there.
//
// A request that sends a bearer is judged by the bearer alone. A cookie sent
// with it never widens it, and a bearer this instance doesn't take is a
// signed-out request (401), never a fall-back to the cookie.
import { type PoolClient, withClient } from "@braino/db";
import { authenticateMcpToken, getSingleWorkspaceState } from "@braino/host";
import { getCurrentUser } from "./current-user.server.js";
import { mcpResource } from "./public-origin.server.js";

export type ApiRole = "owner" | "writer" | "reader";

export interface ApiPrincipal {
  userId: string;
  username: string;
  name: string;
  /** "session" for a signed-in browser, "token" for a bearer. */
  via: "session" | "token";
  /** The token's label; null for a session. */
  tokenLabel: string | null;
  /** This instance's workspace, when the caller is in it. */
  workspaceId: string | null;
  workspaceHandle: string | null;
  /** The role in the workspace: for a token, the role it carries. Null for a
   *  person who reaches only collections shared with them. */
  workspaceRole: ApiRole | null;
}

const RANK: Record<ApiRole, number> = { reader: 1, writer: 2, owner: 3 };

export function roleRank(role: ApiRole | null): number {
  return role ? RANK[role] : 0;
}

function higher(a: ApiRole | null, b: ApiRole | null): ApiRole | null {
  return roleRank(a) >= roleRank(b) ? a : b;
}

/** The bearer a request sends: null when it sends none, "" when the header is
 *  there but empty or not a bearer, so the caller treats it as signed out. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  return header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
}

export async function getApiPrincipal(request: Request): Promise<ApiPrincipal | null> {
  const bearer = bearerToken(request);
  if (bearer !== null) {
    if (!bearer) return null;
    return withClient(async (client) => {
      const principal = await authenticateMcpToken(client, bearer, mcpResource(request));
      if (!principal) return null;
      const found = await client.query<{ username: string; name: string; handle: string }>(
        `SELECT u.username, coalesce(u.name, u.username) AS name, w.handle
           FROM users u, workspaces w
          WHERE u.id = $1 AND w.id = $2 AND u.deactivated_at IS NULL`,
        [principal.userId, principal.workspaceId],
      );
      const row = found.rows[0];
      if (!row) return null;
      return {
        userId: principal.userId,
        username: row.username,
        name: row.name,
        via: "token" as const,
        tokenLabel: principal.label,
        workspaceId: principal.workspaceId,
        workspaceHandle: row.handle,
        workspaceRole: principal.role,
      };
    });
  }
  const user = await getCurrentUser(request);
  if (!user) return null;
  return withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    const role = state.initialized
      ? (
          await client.query<{ role: ApiRole }>(
            "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
            [state.workspace.id, user.id],
          )
        ).rows[0]?.role
      : undefined;
    return {
      userId: user.id,
      username: user.username,
      name: user.name,
      via: "session" as const,
      tokenLabel: null,
      workspaceId: role && state.initialized ? state.workspace.id : null,
      workspaceHandle: role && state.initialized ? state.workspace.handle : null,
      workspaceRole: role ?? null,
    };
  });
}

export function authenticationRequired(): Response {
  return Response.json({ error: "Authentication required." }, { status: 401 });
}

export interface ApiCollection {
  id: string;
  handle: string;
  goal: string;
  workspace_id: string;
  workspace_handle: string;
  owner_id: string;
  visibility: "public" | "private";
  default_node_lifecycle: string | null;
  template_handle: string;
}

interface CollectionAccessRow extends ApiCollection {
  workspace_role: ApiRole | null;
  collection_role: ApiRole | null;
}

const COLLECTION_ACCESS_SELECT = `
  SELECT c.id, c.handle, c.goal, c.workspace_id, w.handle AS workspace_handle, c.owner_id,
         c.visibility, c.default_node_lifecycle,
         coalesce(c.data->>'template_handle', '') AS template_handle,
         wu.role AS workspace_role, cu.role AS collection_role
    FROM collections c
    JOIN workspaces w ON w.id = c.workspace_id
    LEFT JOIN workspace_users wu ON wu.workspace_id = c.workspace_id AND wu.user_id = $1
    LEFT JOIN collection_users cu ON cu.collection_id = c.id AND cu.user_id = $1
   WHERE c.deleted_at IS NULL`;

/** The role a caller holds on a collection, or null when it can't read it. A
 *  token reaches the collections of its one workspace at its own role, as the
 *  MCP server does; a session also takes the person's collection grants. */
function collectionRole(principal: ApiPrincipal, row: CollectionAccessRow): ApiRole | null {
  if (principal.via === "token") {
    if (row.workspace_id !== principal.workspaceId || !row.workspace_role) return null;
    return principal.workspaceRole;
  }
  return higher(row.workspace_role, row.collection_role);
}

function stripAccess(row: CollectionAccessRow): ApiCollection {
  const { workspace_role: _w, collection_role: _c, ...collection } = row;
  return collection;
}

export type CollectionLookup =
  | { state: "not_found" }
  | { state: "no_access"; collection: ApiCollection }
  | { state: "ok"; collection: ApiCollection; role: ApiRole };

/** A live collection by its id or its handle, with the caller's role on it. */
export async function lookupCollection(
  principal: ApiPrincipal,
  idOrHandle: string,
  client?: PoolClient,
): Promise<CollectionLookup> {
  const run = async (c: PoolClient) => {
    const found = await c.query<CollectionAccessRow>(
      `${COLLECTION_ACCESS_SELECT} AND (c.id = $2 OR c.handle = $2)`,
      [principal.userId, idOrHandle],
    );
    const row = found.rows[0];
    if (!row) return { state: "not_found" as const };
    const role = collectionRole(principal, row);
    return role
      ? { state: "ok" as const, collection: stripAccess(row), role }
      : { state: "no_access" as const, collection: stripAccess(row) };
  };
  return client ? run(client) : withClient(run);
}

/** Every live collection the caller can read, by handle, with its role. */
export async function listReadableCollections(
  principal: ApiPrincipal,
  client?: PoolClient,
): Promise<(ApiCollection & { role: ApiRole })[]> {
  const run = async (c: PoolClient) => {
    const found = await c.query<CollectionAccessRow>(
      `${COLLECTION_ACCESS_SELECT} AND (wu.role IS NOT NULL OR cu.role IS NOT NULL)
       ORDER BY c.handle`,
      [principal.userId],
    );
    const out: (ApiCollection & { role: ApiRole })[] = [];
    for (const row of found.rows) {
      const role = collectionRole(principal, row);
      if (role) out.push({ ...stripAccess(row), role });
    }
    return out;
  };
  return client ? run(client) : withClient(run);
}
