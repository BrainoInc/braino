import type { CollectionRole, PoolClient } from "@braino/db";
import { WRITE_ALL, generateUlid, normalizeWriteTypes } from "@braino/shared";

const ROLES = new Set<CollectionRole>(["owner", "writer", "reader"]);

export interface WorkspaceCollaborator {
  id: string;
  email: string;
  username: string;
  name: string;
  role: CollectionRole;
  write_types: string[];
  joined_at: string;
}

export class WorkspaceAccessError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "WorkspaceAccessError";
  }
}

export function normalizeWorkspaceRole(value: unknown): CollectionRole {
  if (typeof value === "string" && ROLES.has(value as CollectionRole)) {
    return value as CollectionRole;
  }
  throw new WorkspaceAccessError("Role must be owner, writer, or reader.", "invalid_role");
}

export function workspaceWriteTypes(memberRole: CollectionRole, raw: unknown): string[] {
  if (memberRole === "owner") return [];
  if (memberRole === "writer") return [WRITE_ALL];
  return normalizeWriteTypes(raw);
}

function mapCollaborator(row: Record<string, unknown>): WorkspaceCollaborator {
  const memberRole = normalizeWorkspaceRole(row.role);
  const joinedAt = row.joined_at;
  return {
    id: String(row.id),
    email: String(row.email),
    username: String(row.username),
    name: String(row.name),
    role: memberRole,
    write_types: workspaceWriteTypes(memberRole, row.write_types),
    joined_at: joinedAt instanceof Date ? joinedAt.toISOString() : String(joinedAt),
  };
}

export async function requireWorkspaceOwner(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
) {
  const found = await client.query<{ role: string }>(
    "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
    [workspaceId, actorId],
  );
  if (found.rows[0]?.role !== "owner") {
    throw new WorkspaceAccessError(
      "Only workspace owners can manage collaborators.",
      "owner_required",
      403,
    );
  }
}

async function collaborator(
  client: PoolClient,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceCollaborator> {
  const found = await client.query(
    `SELECT u.id, u.email, u.username, u.name, wu.role, wu.write_types, wu.joined_at
       FROM workspace_users wu
       JOIN users u ON u.id = wu.user_id
      WHERE wu.workspace_id = $1 AND wu.user_id = $2`,
    [workspaceId, userId],
  );
  if (!found.rows[0]) {
    throw new WorkspaceAccessError("Collaborator not found.", "collaborator_not_found", 404);
  }
  return mapCollaborator(found.rows[0]);
}

export async function listWorkspaceCollaborators(
  client: PoolClient,
  workspaceId: string,
): Promise<WorkspaceCollaborator[]> {
  const found = await client.query(
    `SELECT u.id, u.email, u.username, u.name, wu.role, wu.write_types, wu.joined_at
       FROM workspace_users wu
       JOIN users u ON u.id = wu.user_id
      WHERE wu.workspace_id = $1 AND u.deactivated_at IS NULL
      ORDER BY CASE wu.role WHEN 'owner' THEN 0 WHEN 'writer' THEN 1 ELSE 2 END,
               wu.joined_at, lower(u.username)`,
    [workspaceId],
  );
  return found.rows.map(mapCollaborator);
}

export async function updateWorkspaceCollaborator(
  client: PoolClient,
  input: {
    workspaceId: string;
    actorId: string;
    userId: string;
    role: CollectionRole;
    writeTypes: string[];
  },
): Promise<WorkspaceCollaborator> {
  if (input.actorId === input.userId) {
    throw new WorkspaceAccessError(
      "Use another owner to change your own access.",
      "cannot_change_own_access",
      409,
    );
  }
  const memberRole = normalizeWorkspaceRole(input.role);
  const writeTypes = workspaceWriteTypes(memberRole, input.writeTypes);
  await client.query("BEGIN");
  try {
    await requireWorkspaceOwner(client, input.workspaceId, input.actorId);
    const updated = await client.query(
      `UPDATE workspace_users SET role = $3, write_types = $4
        WHERE workspace_id = $1 AND user_id = $2
        RETURNING user_id`,
      [input.workspaceId, input.userId, memberRole, writeTypes],
    );
    if (!updated.rows[0]) {
      throw new WorkspaceAccessError("Collaborator not found.", "collaborator_not_found", 404);
    }
    const result = await collaborator(client, input.workspaceId, input.userId);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function removeWorkspaceCollaborator(
  client: PoolClient,
  input: { workspaceId: string; actorId: string; userId: string },
): Promise<void> {
  if (input.actorId === input.userId) {
    throw new WorkspaceAccessError(
      "Use another owner to remove your own access.",
      "cannot_change_own_access",
      409,
    );
  }
  await client.query("BEGIN");
  try {
    await requireWorkspaceOwner(client, input.workspaceId, input.actorId);
    const removed = await client.query(
      "DELETE FROM workspace_users WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id",
      [input.workspaceId, input.userId],
    );
    if (!removed.rows[0]) {
      throw new WorkspaceAccessError("Collaborator not found.", "collaborator_not_found", 404);
    }
    await client.query(
      "UPDATE users SET stamp = gen_random_uuid()::text, updated_at = now() WHERE id = $1",
      [input.userId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Clear a collaborator's passkeys, authenticator app and recovery codes, for
 * someone who lost every second factor, and end their sessions and remembered
 * devices. Only an owner may, never on their own account: their next sign-in
 * with their password sets up a new second factor before anything else
 * (decision_01M644G6E43RGT50NFWW92CM08, decision_01M9ZGQHTMAHMRWWKJAF2JNMKE). An instance may have no way to send
 * email, so this, and not an emailed link, is how a lost second factor is
 * replaced.
 */
export async function resetCollaboratorSecondFactor(
  client: PoolClient,
  input: { workspaceId: string; actorId: string; userId: string },
): Promise<void> {
  if (input.actorId === input.userId) {
    throw new WorkspaceAccessError(
      "Ask another owner to reset your own second factor.",
      "cannot_change_own_access",
      409,
    );
  }
  await client.query("BEGIN");
  try {
    await requireWorkspaceOwner(client, input.workspaceId, input.actorId);
    const member = await client.query(
      "SELECT 1 FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
      [input.workspaceId, input.userId],
    );
    if (!member.rows[0]) {
      throw new WorkspaceAccessError("Collaborator not found.", "collaborator_not_found", 404);
    }
    await client.query("DELETE FROM passkeys WHERE user_id = $1", [input.userId]);
    await client.query("DELETE FROM authenticator_apps WHERE user_id = $1", [input.userId]);
    await client.query(
      "UPDATE users SET stamp = gen_random_uuid()::text, updated_at = now() WHERE id = $1",
      [input.userId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * An owner's reset of a collaborator who lost what they sign in with, ported
 * from Hosted Braino's lib/account-reset.server.ts (there a superadmin's). It
 * keeps the person, their history and access, moves the account to `email`, an
 * address the owner checked outside Braino, removes their password, passkeys,
 * authenticator app and any pending phone approval, and gives the account a new
 * stamp, which ends every session and remembered device. The caller then
 * emails the new address the link that chooses a new password; the second
 * factor follows on the next sign-in. Returns the address, normalized.
 */
export async function resetCollaboratorAccount(
  client: PoolClient,
  input: { workspaceId: string; actorId: string; userId: string; email: string },
): Promise<{ email: string; name: string }> {
  if (input.actorId === input.userId) {
    throw new WorkspaceAccessError(
      "Ask another owner to reset your own account.",
      "cannot_change_own_access",
      409,
    );
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new WorkspaceAccessError("Enter a valid email address.", "invalid_email");
  }
  await client.query("BEGIN");
  try {
    await requireWorkspaceOwner(client, input.workspaceId, input.actorId);
    const member = await client.query<{
      email: string | null;
      name: string | null;
      username: string | null;
      had_password: boolean;
      passkeys: number;
      authenticator_apps: number;
    }>(
      `SELECT u.email, u.name, u.username, u.password_hash IS NOT NULL AS had_password,
              (SELECT count(*)::int FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
              (SELECT count(*)::int FROM authenticator_apps a WHERE a.user_id = u.id)
                AS authenticator_apps
         FROM workspace_users wu JOIN users u ON u.id = wu.user_id
        WHERE wu.workspace_id = $1 AND wu.user_id = $2 AND u.deactivated_at IS NULL
        FOR UPDATE OF u`,
      [input.workspaceId, input.userId],
    );
    const target = member.rows[0];
    if (!target) {
      throw new WorkspaceAccessError("Collaborator not found.", "collaborator_not_found", 404);
    }
    const used = await client.query(
      "SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2 LIMIT 1",
      [email, input.userId],
    );
    if (used.rows[0]) {
      throw new WorkspaceAccessError(
        "That email belongs to another Braino account.",
        "email_taken",
        409,
      );
    }
    await client.query("DELETE FROM phone_approvals WHERE user_id = $1", [input.userId]);
    await client.query("DELETE FROM authenticator_apps WHERE user_id = $1", [input.userId]);
    await client.query("DELETE FROM passkeys WHERE user_id = $1", [input.userId]);
    await client.query(
      `UPDATE users
          SET email = $2, password_hash = NULL,
              stamp = gen_random_uuid()::text, updated_at = now()
        WHERE id = $1`,
      [input.userId, email],
    );
    await client.query(
      `INSERT INTO audit_events
         (event_id, at, by_user, workspace_id, entity_type, entity_id, op,
          before_json, after_json, reason)
       VALUES ($1, now(), $2, $3, 'user', $4, 'entity.update', $5::jsonb, $6::jsonb, $7)`,
      [
        `evt_${generateUlid()}`,
        input.actorId,
        input.workspaceId,
        input.userId,
        JSON.stringify({
          email: target.email,
          had_password: target.had_password,
          passkeys: target.passkeys,
          authenticator_apps: target.authenticator_apps,
        }),
        JSON.stringify({ email, credentials_cleared: true, sessions_invalidated: true }),
        "Owner account reset",
      ],
    );
    await client.query("COMMIT");
    return { email, name: target.name?.trim() || target.username || email };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
