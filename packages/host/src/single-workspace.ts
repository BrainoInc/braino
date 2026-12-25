import type { PoolClient } from "@braino/db";
import { generateUlid, makeEntityId } from "@braino/shared";
import { addWorkspaceByHandle } from "./host.js";

export class SingleWorkspaceAlreadyInitializedError extends Error {
  constructor() {
    super("This Braino deployment already has its workspace.");
    this.name = "SingleWorkspaceAlreadyInitializedError";
  }
}

export class SingleWorkspaceInvariantError extends Error {
  constructor(count: number) {
    super(`A single-workspace Braino deployment cannot contain ${count} workspaces.`);
    this.name = "SingleWorkspaceInvariantError";
  }
}

export interface SingleWorkspace {
  id: string;
  handle: string;
  name: string;
}

export type SingleWorkspaceState =
  | { initialized: false }
  | { initialized: true; workspace: SingleWorkspace };

export interface InitializeSingleWorkspaceInput {
  workspaceHandle: string;
  workspaceName: string;
  ownerEmail: string;
  ownerUsername: string;
  ownerName: string;
  /** Null when the owner signs in with their central Braino account alone. */
  ownerPasswordHash: string | null;
  /** The central account setting this Braino up, which the owner is from then
   *  on ("Log in with Braino", decision_01MACH9393GCHD1CE7MZ29QTPZ). */
  centralAccount?: { issuer: string; subject: string };
  /** Who the workspace is for, when the owner already said so where they
   *  asked for this Braino. The guide then starts past that question. */
  audience?: "personal" | "team";
}

export interface InitializedSingleWorkspace {
  workspace: SingleWorkspace;
  owner: {
    id: string;
    email: string;
    username: string;
    name: string;
    stamp: string;
  };
}

function required(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

export async function getSingleWorkspaceState(client: PoolClient): Promise<SingleWorkspaceState> {
  const result = await client.query<SingleWorkspace>(
    "SELECT id, handle, name FROM workspaces ORDER BY created_at, id",
  );
  if (result.rows.length === 0) return { initialized: false };
  if (result.rows.length > 1) throw new SingleWorkspaceInvariantError(result.rows.length);
  return { initialized: true, workspace: result.rows[0] as SingleWorkspace };
}

export async function initializeSingleWorkspace(
  client: PoolClient,
  input: InitializeSingleWorkspaceInput,
): Promise<InitializedSingleWorkspace> {
  const workspaceHandle = required(input.workspaceHandle, "Workspace handle").toLowerCase();
  const workspaceName = required(input.workspaceName, "Workspace name");
  const ownerEmail = required(input.ownerEmail, "Owner email").toLowerCase();
  const ownerUsername = required(input.ownerUsername, "Owner username").toLowerCase();
  const ownerName = required(input.ownerName, "Owner name");
  const ownerPasswordHash =
    input.ownerPasswordHash === null && input.centralAccount
      ? null
      : required(input.ownerPasswordHash ?? "", "Owner password hash");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    throw new Error("Owner email is invalid.");
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(ownerUsername)) {
    throw new Error("Owner username must use lowercase letters, numbers, hyphens, or underscores.");
  }

  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('braino_single_workspace_setup'))");
    const state = await getSingleWorkspaceState(client);
    if (state.initialized) throw new SingleWorkspaceAlreadyInitializedError();

    const ownerId = makeEntityId("user", generateUlid());
    const insertedOwner = await client.query<{ stamp: string }>(
      `INSERT INTO users (id, username, name, email, password_hash, data)
       VALUES ($1, $2, $3, $4, $5, jsonb_build_object('collectionSetup', $6::jsonb))
       RETURNING stamp`,
      [
        ownerId,
        ownerUsername,
        ownerName,
        ownerEmail,
        ownerPasswordHash,
        // The same steps the guide's own audience question leads to.
        JSON.stringify(
          input.audience === "personal"
            ? { step: "uses", personal: true }
            : input.audience === "team"
              ? { step: "communication", personal: false }
              : { step: "audience" },
        ),
      ],
    );
    const ownerStamp = insertedOwner.rows[0]?.stamp;
    if (!ownerStamp) throw new Error("The owner session stamp was not created.");

    if (input.centralAccount) {
      await client.query(
        `INSERT INTO external_identities (issuer, subject, user_id, last_sign_in_at)
         VALUES ($1, $2, $3, now())`,
        [input.centralAccount.issuer, input.centralAccount.subject, ownerId],
      );
    }

    const created = await addWorkspaceByHandle(
      { handle: workspaceHandle, ownerUserId: ownerId },
      client,
    );
    await client.query("UPDATE workspaces SET name = $2, updated_at = now() WHERE id = $1", [
      created.id,
      workspaceName,
    ]);
    await client.query("COMMIT");

    return {
      workspace: { id: created.id, handle: created.handle, name: workspaceName },
      owner: {
        id: ownerId,
        email: ownerEmail,
        username: ownerUsername,
        name: ownerName,
        stamp: ownerStamp,
      },
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Whether a workspace is one person's own rather than a team's
 * (workspaces.personal_user_id): `braino connect` sets Braino up for every
 * project of a personal workspace, and for the project it runs in, in files
 * the team commits, for a team's.
 */
export async function isPersonalWorkspace(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  const found = await client.query<{ personal: boolean }>(
    `SELECT personal_user_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM workspace_onboarding o JOIN users u ON u.id=o.user_id
        WHERE o.workspace_id=$1 AND o.joined_as='creator' AND u.data->'personalUse'='true'::jsonb
      ) AS personal FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return found.rows[0]?.personal ?? false;
}
